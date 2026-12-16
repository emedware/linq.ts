import type {
	CacheSyncChange,
	CacheSyncConflict,
	CacheSyncCursor,
	CacheSyncIdMapping,
	CacheSyncKey,
	CacheSyncRemoteChange,
	CacheSyncStoreDescriptor,
	CacheSyncTransport,
} from '@linq.ts/core/cache-sync'
import {
	CacheSyncResetError,
	cacheSyncKeyString,
	keyOfRow,
	newCreationRequestId,
	orderCacheSyncChanges,
	remapCacheSyncKeys,
	tableDescriptor,
	validateCacheSyncDescriptor,
	validateCacheSyncPullResult,
	validateCacheSyncPushResult,
} from '@linq.ts/core/cache-sync'
import {
	type AExecutor,
	AStore,
	ATable,
	assertReadableQueryable,
	assertWriteAllowed,
	type WriteCommand as CoreWriteCommand,
	MemQueryable,
	type Queryable,
	type Transaction,
	type WriteTarget,
} from '@linq.ts/core/provide'
import { closeDatabase, type IdbDatabase, openDatabase } from './idb'
import { runSharedIdbTransaction, storeDelete, storeGetAll, storePut } from './shared'
import type { IndexedDbConfig } from './types'

export const CACHE_META_STORE = '__cache_meta'
export const CACHE_ROWS_STORE = '__cache_rows'
export const CACHE_PENDING_STORE = '__cache_pending'
export const CACHE_STAGE_STORE = '__cache_stage'

export interface CachedStoreOptions {
	/** UI-selected point of view; partitions durable state. */
	pov: string
	transport: CacheSyncTransport
	/**
	 * Cross-tab coordination. Defaults to Web Locks + BroadcastChannel when
	 * available; any object with `withLock`/`publish` works (tests).
	 */
	coordination?: CacheCoordination
	now?: () => number
	/** Injectable fetch-free clock for lock staleness (ms). */
	lockTtlMs?: number
}
export interface CacheCoordination {
	withLock<T>(key: string, fn: () => Promise<T>): Promise<T>
	publish?(message: CacheCoordinationMessage): void
}
export interface CacheCoordinationMessage {
	type: 'cache-sync-lock' | 'cache-sync-done' | 'cache-pov-switch'
	partition: string
	pov: string
	origin?: string
	at?: number
}
export function defaultCoordination(): CacheCoordination {
	const locks = (
		globalThis as {
			navigator?: {
				locks?: { request(name: string, cb: () => Promise<unknown>): Promise<unknown> }
			}
		}
	).navigator?.locks
	let channel: BroadcastChannel | undefined
	try {
		channel =
			typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('linq-cache-sync') : undefined
		// Node's BroadcastChannel keeps the event loop alive; browsers have no unref.
		;(channel as unknown as { unref?: () => void } | undefined)?.unref?.()
	} catch {
		channel = undefined
	}
	return {
		async withLock(key, fn) {
			if (locks) return (await locks.request(key, fn)) as never
			// Fallback: in-process queue per key (single-tab correctness).
			const holder = defaultCoordination as unknown as { _q?: Map<string, Promise<unknown>> }
			holder._q ??= new Map()
			const queues = holder._q
			const prev = queues.get(key) ?? Promise.resolve()
			let release!: () => void
			const gate = new Promise<void>((r) => {
				release = r
			})
			queues.set(
				key,
				prev.then(() => gate)
			)
			await prev.catch(() => undefined)
			try {
				return await fn()
			} finally {
				release()
			}
		},
		publish(message) {
			try {
				channel?.postMessage(message)
			} catch {
				/* ignore */
			}
		},
	}
}
interface PendingRec {
	id: string
	table: string
	key: CacheSyncKey
	keyStr: string
	op: 'insert' | 'update' | 'delete'
	row: Record<string, unknown> | null
	fields: string[]
	creationRequestId?: string
	generation: number
	submittedGeneration?: number
	baseRow: Record<string, unknown> | null
}
interface MetaRec {
	partition: string
	pov: string
	storeId: string
	schemaGeneration: string
	cursor: CacheSyncCursor | null
	nextTemp: number
	generation: number
	authGeneration?: string
}
interface RowRec {
	id: string
	table: string
	key: CacheSyncKey
	keyStr: string
	row: Record<string, unknown>
}
function clone<T>(v: T): T {
	const sc = (globalThis as { structuredClone?: <U>(x: U) => U }).structuredClone
	return typeof sc === 'function' ? sc(v) : (JSON.parse(JSON.stringify(v)) as T)
}
function recId(partition: string, table: string, keyStr: string): string {
	return `${partition}\u0000${table}\u0000${keyStr}`
}
export function cachedDbConfig(dbName: string, version = 2): IndexedDbConfig {
	return {
		dbName,
		version,
		stores: {
			[CACHE_ROWS_STORE]: { keyPath: 'id' },
			[CACHE_PENDING_STORE]: { keyPath: 'id' },
			[CACHE_META_STORE]: { keyPath: 'partition' },
			[CACHE_STAGE_STORE]: { keyPath: 'id' },
		},
	}
}
export function partitionOf(storeId: string, pov: string): string {
	return `${storeId}\u0000${pov}`
}
export interface CacheConflict {
	table: string
	key: CacheSyncKey
	op: PendingRec['op']
	localRow: Record<string, unknown> | null
	remoteRow: Record<string, unknown> | null
	reason: CacheSyncConflict['reason']
}
export interface PullOutcome {
	status: 'applied' | 'conflicted' | 'reset-required'
	conflicts: CacheConflict[]
	cursor: CacheSyncCursor | null
}
export interface PushOutcome {
	status: 'accepted' | 'refused' | 'noop'
	conflicts: CacheConflict[]
	mappings: CacheSyncIdMapping[]
	affected: number
}
export interface Resolution {
	table: string
	key: CacheSyncKey
	choice: 'remote' | 'local' | 'replacement'
	row?: Record<string, unknown>
}

export class BrowserCachedStore extends AStore<string> implements Transaction<string> {
	private povValue: string
	private candidate: {
		cursor: CacheSyncCursor
		changes: CacheSyncRemoteChange[]
		snapshotRows: Map<string, Record<string, unknown>[]>
		conflicts: CacheConflict[]
		remoteBase: Map<string, Record<string, unknown> | null>
		partition: string
		decisions: Map<string, Resolution>
	} | null = null
	private readonly origin = newCreationRequestId()
	private readonly coordination: CacheCoordination
	constructor(
		private readonly dbConfig: IndexedDbConfig,
		private readonly descriptor: CacheSyncStoreDescriptor,
		private readonly options: CachedStoreOptions
	) {
		super()
		validateCacheSyncDescriptor(descriptor)
		this.povValue = options.pov
		this.coordination = options.coordination ?? defaultCoordination()
	}
	get owner(): AExecutor<string> {
		return this
	}
	get pov(): string {
		return this.povValue
	}
	get partition(): string {
		return this.part()
	}
	setPOV(pov: string): void {
		this.povValue = pov
		this.coordination.publish?.({
			type: 'cache-pov-switch',
			partition: this.part(pov),
			pov,
			origin: this.origin,
		})
	}
	private part(pov = this.povValue): string {
		return partitionOf(this.descriptor.storeId, pov)
	}
	private lockKey(pov = this.povValue): string {
		return `linq-cache-sync:${this.part(pov)}`
	}
	from<Entry extends object>(table: string): CachedTable<Entry> {
		tableDescriptor(this.descriptor, table)
		return new CachedTable<Entry>(this, table)
	}
	store<Entry extends object>(table: string): CachedTable<Entry> {
		return this.from<Entry>(table)
	}
	async beginTransaction(): Promise<Transaction<string>> {
		return this
	}
	async beginScopedTransaction(
		_t: readonly WriteTarget<unknown, string>[]
	): Promise<Transaction<string>> {
		return this
	}
	query<Entry extends object>(target: WriteTarget<Entry, string>): Queryable<Entry> {
		return this.from<Entry>(target.handle).toQueryable()
	}
	async commit(): Promise<void> {
		/* per-operation writes are atomic */
	}
	async rollback(): Promise<void> {
		throw new Error(
			'BrowserCachedStore is not itself a transaction; use store.transaction(targets, cb) for staged rollback.'
		)
	}
	private async withDb<T>(fn: (db: IdbDatabase) => Promise<T>): Promise<T> {
		const db = await openDatabase(this.dbConfig)
		try {
			return await fn(db)
		} finally {
			closeDatabase(db)
		}
	}
	private async readAll(store: string): Promise<Record<string, unknown>[]> {
		return this.withDb(async (db) => {
			const tx = db.transaction(store, 'readonly')
			return (await storeGetAll(tx.objectStore(store))) as Record<string, unknown>[]
		})
	}
	private async meta(part = this.part()): Promise<MetaRec | null> {
		const all = await this.readAll(CACHE_META_STORE)
		return (all.find((r) => r.partition === part) as unknown as MetaRec | undefined) ?? null
	}
	private async saveMeta(meta: MetaRec): Promise<void> {
		await this.withDb(async (db) => {
			const tx = db.transaction(CACHE_META_STORE, 'readwrite')
			const done = txDone(tx)
			await storePut(tx.objectStore(CACHE_META_STORE), clone(meta))
			await done
		})
	}
	private async ensureMeta(part = this.part()): Promise<MetaRec> {
		const m = await this.meta(part)
		if (m) return m
		const pov = part.split('\u0000')[1] ?? this.povValue
		const fresh: MetaRec = {
			partition: part,
			pov,
			storeId: this.descriptor.storeId,
			schemaGeneration: this.descriptor.schemaGeneration,
			cursor: null,
			nextTemp: -1,
			generation: 0,
		}
		await this.saveMeta(fresh)
		return fresh
	}
	private async rows(part = this.part()): Promise<RowRec[]> {
		const all = await this.readAll(CACHE_ROWS_STORE)
		return all.filter((r) => String(r.id).startsWith(`${part}\u0000`)) as unknown as RowRec[]
	}
	private async pending(part = this.part()): Promise<PendingRec[]> {
		const all = await this.readAll(CACHE_PENDING_STORE)
		return all.filter((r) => String(r.id).startsWith(`${part}\u0000`)) as unknown as PendingRec[]
	}
	private async atomic(
		stores: string[],
		fn: (tx: { objectStore(n: string): import('./idb').IdbObjectStore }) => Promise<void>
	): Promise<void> {
		await runSharedIdbTransaction(this.dbConfig, stores, async (tx) => {
			await fn(tx)
		})
	}
	async readTableRows<Entry>(table: string, part = this.part()): Promise<Entry[]> {
		tableDescriptor(this.descriptor, table)
		const rows = await this.rows(part)
		return rows.filter((r) => r.table === table).map((r) => clone(r.row) as Entry)
	}
	async pendingChanges(part = this.part()): Promise<CacheSyncChange[]> {
		const pend = await this.pending(part)
		return pend.map((p) => ({
			table: p.table,
			key: p.key,
			op: p.op,
			...(p.row ? { row: clone(p.row) } : {}),
			fields: [...p.fields],
			...(p.creationRequestId ? { creationRequestId: p.creationRequestId } : {}),
			generation: p.generation,
		}))
	}
	/** RAM-only candidate conflicts (never persisted). */
	get candidateConflicts(): CacheConflict[] {
		return this.candidate ? clone(this.candidate.conflicts) : []
	}
	get hasCandidate(): boolean {
		return this.candidate != null
	}
	get __descriptor(): CacheSyncStoreDescriptor {
		return this.descriptor
	}
	get __options(): CachedStoreOptions {
		return this.options
	}
	get __config(): IndexedDbConfig {
		return this.dbConfig
	}

	/** Apply a normalized write command locally + journal pending changes atomically. */
	async applyCommand<Entry extends object>(
		table: string,
		command: CoreWriteCommand<Entry, never>,
		part = this.part()
	): Promise<readonly Entry[]> {
		const t = tableDescriptor(this.descriptor, table)
		const meta = await this.ensureMeta(part)
		const currentRows = (await this.rows(part)).filter((r) => r.table === table)
		const rowMap = new Map(currentRows.map((r) => [r.keyStr, clone(r.row)]))
		const order: string[] = currentRows.map((r) => r.keyStr)
		const pendMap = new Map(
			(await this.pending(part)).filter((p) => p.table === table).map((p) => [p.keyStr, p])
		)
		let gen = meta.generation
		const bump = () => ++gen
		const coalesce = (
			key: CacheSyncKey,
			op: PendingRec['op'],
			row: Record<string, unknown> | null,
			baseRow: Record<string, unknown> | null
		) => {
			const keyStr = cacheSyncKeyString(key)
			const prev = pendMap.get(keyStr)
			const fields = row
				? Object.keys(row).filter(
						(f) => !baseRow || JSON.stringify(row[f]) !== JSON.stringify(baseRow[f])
					)
				: []
			if (prev?.op === 'insert' && op === 'delete') {
				pendMap.delete(keyStr)
				return
			}
			if (prev?.op === 'insert' && op === 'update' && row) {
				prev.row = clone(row)
				prev.fields = [...new Set([...prev.fields, ...fields])]
				prev.generation = bump()
				return
			}
			if (prev) {
				prev.op = op === 'delete' ? 'delete' : prev.op === 'insert' ? 'insert' : 'update'
				prev.row = op === 'delete' ? null : row ? clone(row) : prev.row
				prev.fields = [...new Set([...prev.fields, ...fields])]
				prev.generation = bump()
				return
			}
			pendMap.set(keyStr, {
				id: recId(part, table, keyStr),
				table,
				key: clone(key),
				keyStr,
				op,
				row: row ? clone(row) : null,
				fields: op === 'insert' ? Object.keys(row ?? {}) : fields,
				...(op === 'insert' && t.generatedKeyColumn
					? { creationRequestId: newCreationRequestId() }
					: {}),
				generation: bump(),
				baseRow: baseRow ? clone(baseRow) : null,
			})
		}
		const putLocal = (row: Record<string, unknown>) => {
			const k = cacheSyncKeyString(keyOfRow(row, t))
			if (!rowMap.has(k)) order.push(k)
			rowMap.set(k, clone(row))
		}
		const delLocal = (key: CacheSyncKey) => {
			const k = cacheSyncKeyString(key)
			rowMap.delete(k)
			const i = order.indexOf(k)
			if (i >= 0) order.splice(i, 1)
		}
		const affected: Entry[] = []
		const assignTemp = (row: Record<string, unknown>): Record<string, unknown> => {
			if (!t.generatedKeyColumn) return row
			const col = t.generatedKeyColumn
			const v = row[col]
			if ((typeof v === 'number' && v > 0) || v == null || v === 0) {
				meta.nextTemp = Math.min(meta.nextTemp, -1)
				const out = { ...row, [col]: meta.nextTemp }
				meta.nextTemp--
				return out
			}
			return row
		}
		const materialize = async (source: unknown): Promise<Record<string, unknown>[]> => {
			assertReadableQueryable(source as never, 'source')
			const sync = (source as { syncQueryable?: { toArray(): unknown } }).syncQueryable
			const raw: unknown =
				sync !== undefined
					? sync.toArray()
					: await (source as { toArray(): Promise<unknown> }).toArray()
			if (
				raw == null ||
				typeof raw !== 'object' ||
				typeof (raw as Iterable<unknown>)[Symbol.iterator] !== 'function'
			)
				throw new Error(
					'source-driven command source must be enumerable before changing the target.'
				)
			return [...(raw as Iterable<unknown>)].map((r) => clone(r as Record<string, unknown>))
		}
		const predOf = (match: unknown) =>
			typeof match === 'function'
				? (row: Record<string, unknown>) => (match as (r: unknown) => boolean)(clone(row))
				: (row: Record<string, unknown>) =>
						Object.entries(match as Record<string, unknown>).every(
							([k, w]) => w === undefined || JSON.stringify(row[k]) === JSON.stringify(w)
						)
		if (command.kind === 'insert') {
			for (const rawRow of command.rows) {
				const row = assignTemp(clone(rawRow) as Record<string, unknown>)
				const key = keyOfRow(row, t)
				if (rowMap.has(cacheSyncKeyString(key)))
					throw new Error(`cache insert duplicate key ${cacheSyncKeyString(key)} in '${table}'.`)
				const base = pendMap.get(cacheSyncKeyString(key))?.baseRow ?? null
				putLocal(row)
				coalesce(key, 'insert', row, base)
				affected.push(clone(row) as Entry)
			}
		} else if (command.kind === 'update') {
			const pred = predOf(command.match)
			const hits = order.filter((k) => {
				const r = rowMap.get(k)
				return r && pred(r)
			})
			if (command.expected === 'one' && hits.length !== 1)
				throw new Error(`Expected exactly one row for update, but ${hits.length} rows matched.`)
			for (const k of hits) {
				const before = clone(rowMap.get(k) as Record<string, unknown>)
				const patch =
					typeof command.patch === 'function'
						? (command.patch as (r: unknown) => object)(clone(before))
						: command.patch
				const after = { ...before } as Record<string, unknown>
				for (const [f, v] of Object.entries(patch as Record<string, unknown>))
					if (v !== undefined) after[f] = v
				const prev = pendMap.get(k)
				putLocal(after)
				coalesce(keyOfRow(after, t), 'update', after, prev?.baseRow ?? before)
				affected.push(clone(after) as Entry)
			}
		} else if (command.kind === 'delete') {
			const pred = predOf(command.match)
			const hits = order.filter((k) => {
				const r = rowMap.get(k)
				return r && pred(r)
			})
			if (command.expected === 'one' && hits.length !== 1)
				throw new Error(`Expected exactly one row for delete, but ${hits.length} rows matched.`)
			for (const k of hits) {
				const before = clone(rowMap.get(k) as Record<string, unknown>)
				const prev = pendMap.get(k)
				delLocal(keyOfRow(before, t))
				coalesce(keyOfRow(before, t), 'delete', null, prev?.baseRow ?? before)
				affected.push(before as Entry)
			}
		} else if (command.kind === 'upsert') {
			const pred = predOf(command.match)
			const hitKey = order.find((k) => {
				const r = rowMap.get(k)
				return r && pred(r)
			})
			if (hitKey) {
				const before = clone(rowMap.get(hitKey) as Record<string, unknown>)
				const patch =
					typeof command.patch === 'function'
						? (command.patch as (r: unknown) => object)(clone(before))
						: command.patch
				const after = { ...before } as Record<string, unknown>
				for (const [f, v] of Object.entries(patch as Record<string, unknown>))
					if (v !== undefined) after[f] = v
				const prev = pendMap.get(hitKey)
				putLocal(after)
				coalesce(keyOfRow(after, t), 'update', after, prev?.baseRow ?? before)
				affected.push(clone(after) as Entry)
			} else {
				const row = assignTemp(clone(command.insert) as Record<string, unknown>)
				const key = keyOfRow(row, t)
				putLocal(row)
				coalesce(key, 'insert', row, null)
				affected.push(clone(row) as Entry)
			}
		} else if (command.kind === 'mergeFrom' || command.kind === 'deleteFrom') {
			const sourceRows = await materialize(command.source)
			if (command.kind === 'deleteFrom') {
				const hits = new Set<string>()
				for (const k of order) {
					const r = rowMap.get(k)
					if (
						r &&
						sourceRows.some((sr) =>
							(command.match as (a: unknown, b: unknown) => boolean)(clone(r), clone(sr))
						)
					)
						hits.add(k)
				}
				if (rowMap.size > 0 && hits.size === rowMap.size && !command.allowFullTable)
					throw new Error(
						'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
					)
				if (command.expected === 'one' && hits.size !== 1)
					throw new Error(`Expected exactly one row for deleteFrom, but ${hits.size} rows matched.`)
				for (const k of hits) {
					const before = clone(rowMap.get(k) as Record<string, unknown>)
					const prev = pendMap.get(k)
					delLocal(keyOfRow(before, t))
					coalesce(keyOfRow(before, t), 'delete', null, prev?.baseRow ?? before)
					affected.push(before as Entry)
				}
			} else {
				const claimed = new Set<string>()
				for (let i = 0; i < sourceRows.length; i++) {
					const sr = sourceRows[i] as Record<string, unknown>
					let hitKey: string | null = null
					for (const k of order) {
						const r = rowMap.get(k)
						if (r && (command.match as (a: unknown, b: unknown) => boolean)(clone(r), clone(sr))) {
							if (hitKey)
								throw new Error(
									`mergeFrom source row ${i} matches multiple target rows; refusing to change the target.`
								)
							if (claimed.has(k))
								throw new Error(
									'mergeFrom target row matched by multiple source rows; refusing to change the target.'
								)
							hitKey = k
						}
					}
					if (!hitKey) {
						if (command.whenNotMatched) {
							const row = assignTemp(
								clone(command.whenNotMatched(clone(sr) as never)) as Record<string, unknown>
							)
							putLocal(row)
							coalesce(keyOfRow(row, t), 'insert', row, null)
							affected.push(clone(row) as Entry)
						}
						continue
					}
					claimed.add(hitKey)
					if (command.whenMatched) {
						const before = clone(rowMap.get(hitKey) as Record<string, unknown>)
						const patch = command.whenMatched(clone(before) as never, clone(sr) as never)
						const after = { ...before } as Record<string, unknown>
						for (const [f, v] of Object.entries(patch as Record<string, unknown>))
							if (v !== undefined) after[f] = v
						const prev = pendMap.get(hitKey)
						putLocal(after)
						coalesce(keyOfRow(after, t), 'update', after, prev?.baseRow ?? before)
						affected.push(clone(after) as Entry)
					}
				}
			}
		}
		meta.generation = gen
		const allPend = [...pendMap.values()]
		await this.atomic([CACHE_ROWS_STORE, CACHE_PENDING_STORE, CACHE_META_STORE], async (tx) => {
			const rowStore = tx.objectStore(CACHE_ROWS_STORE)
			const pendStore = tx.objectStore(CACHE_PENDING_STORE)
			const prevRows = (await storeGetAll(rowStore)) as RowRec[]
			const ops: Promise<unknown>[] = []
			for (const r of prevRows)
				if (String(r.id).startsWith(`${part}\u0000`) && r.table === table)
					ops.push(storeDelete(rowStore, r.id))
			const prevPend = (await storeGetAll(pendStore)) as PendingRec[]
			for (const p of prevPend)
				if (String(p.id).startsWith(`${part}\u0000`) && p.table === table)
					ops.push(storeDelete(pendStore, p.id))
			for (const k of order) {
				const row = rowMap.get(k) as Record<string, unknown>
				ops.push(
					storePut(rowStore, {
						id: recId(part, table, k),
						table,
						key: keyOfRow(row, t),
						keyStr: k,
						row: clone(row),
					})
				)
			}
			for (const p of allPend) ops.push(storePut(pendStore, clone(p)))
			ops.push(storePut(tx.objectStore(CACHE_META_STORE), clone(meta)))
			await Promise.all(ops)
		})
		return affected
	}
	protected doExecute<Entry extends object, Source>(
		target: WriteTarget<Entry, string>,
		command: CoreWriteCommand<Entry, Source>,
		result: 'count'
	): Promise<number>
	protected doExecute<Entry extends object, Source>(
		target: WriteTarget<Entry, string>,
		command: CoreWriteCommand<Entry, Source>,
		result: 'rows'
	): Promise<readonly Entry[]>
	protected async doExecute<Entry extends object, Source>(
		target: WriteTarget<Entry, string>,
		command: CoreWriteCommand<Entry, Source>,
		result: 'count' | 'rows'
	): Promise<number | readonly Entry[]> {
		assertWriteAllowed(command)
		const rows = await this.applyCommand<Entry>(
			target.handle,
			command as CoreWriteCommand<Entry, never>
		)
		return result === 'count' ? rows.length : rows
	}

	private conflictsFor(
		changes: CacheSyncRemoteChange[],
		pend: PendingRec[],
		part: string
	): CacheConflict[] {
		void part
		const pendByKey = new Map(pend.map((p) => [`${p.table} ${p.keyStr}`, p]))
		const out: CacheConflict[] = []
		for (const c of changes) {
			const p = pendByKey.get(`${c.table} ${cacheSyncKeyString(c.key)}`)
			if (!p) continue
			out.push({
				table: c.table,
				key: c.key,
				op: p.op,
				localRow: p.row ? clone(p.row) : null,
				remoteRow: c.row ? clone(c.row) : null,
				reason: c.row ? 'remote-changed' : 'remote-deleted',
			})
		}
		return out
	}
	private async publishCandidate(
		part: string,
		cursor: CacheSyncCursor,
		changes: CacheSyncRemoteChange[],
		snapshotRows: Map<string, Record<string, unknown>[]>,
		conflicts: CacheConflict[]
	): Promise<void> {
		const remoteBase = new Map<string, Record<string, unknown> | null>()
		for (const c of changes)
			remoteBase.set(`${c.table} ${cacheSyncKeyString(c.key)}`, c.row ? clone(c.row) : null)
		for (const [table, rows] of snapshotRows)
			for (const r of rows) {
				const t = tableDescriptor(this.descriptor, table)
				remoteBase.set(`${table} ${cacheSyncKeyString(keyOfRow(r, t))}`, clone(r))
			}
		this.candidate = {
			cursor,
			changes: clone(changes),
			snapshotRows,
			conflicts: clone(conflicts),
			remoteBase,
			partition: part,
			decisions: new Map(),
		}
	}
	private async applyRemoteAtomically(
		part: string,
		cursor: CacheSyncCursor | null,
		snapshot: Map<string, Record<string, unknown>[]>,
		changes: CacheSyncRemoteChange[],
		keepPendingFor: Set<string>,
		revisedPending?: readonly PendingRec[]
	): Promise<void> {
		const meta = await this.ensureMeta(part)
		if (cursor) meta.cursor = cursor
		const pend = await this.pending(part)
		const keep = new Set(
			pend.filter((p) => keepPendingFor.has(`${p.table} ${p.keyStr}`)).map((p) => p.id)
		)
		for (const rp of revisedPending ?? []) keep.add(rp.id)
		const existing = await this.rows(part)
		const finalRows = new Map<string, RowRec>()
		for (const r of existing) finalRows.set(r.id, clone(r))
		if (snapshot.size > 0) {
			for (const [table, rows] of snapshot) {
				const t = tableDescriptor(this.descriptor, table)
				for (const id of [...finalRows.keys()]) {
					const rec = finalRows.get(id) as RowRec
					if (rec.table === table) finalRows.delete(id)
				}
				for (const row of rows) {
					const k = cacheSyncKeyString(keyOfRow(row, t))
					finalRows.set(recId(part, table, k), {
						id: recId(part, table, k),
						table,
						key: keyOfRow(row, t),
						keyStr: k,
						row: clone(row),
					})
				}
			}
		}
		for (const c of changes) {
			const id = recId(part, c.table, cacheSyncKeyString(c.key))
			const held = pend.some(
				(p) =>
					p.table === c.table &&
					p.keyStr === cacheSyncKeyString(c.key) &&
					keepPendingFor.has(`${p.table} ${p.keyStr}`)
			)
			if (held) continue
			if (c.row) {
				const t = tableDescriptor(this.descriptor, c.table)
				finalRows.set(id, {
					id,
					table: c.table,
					key: c.key,
					keyStr: cacheSyncKeyString(c.key),
					row: remapCacheSyncKeys(clone(c.row), [], this.descriptor, c.table),
				})
				void t
			} else finalRows.delete(id)
		}
		// Revised pending edits (keep-local bases / replacements) become the
		// visible local rows in the SAME transaction that advances the cursor.
		for (const rp of revisedPending ?? []) {
			if (rp.op === 'delete' || !rp.row) finalRows.delete(rp.id)
			else
				finalRows.set(rp.id, {
					id: rp.id,
					table: rp.table,
					key: rp.key,
					keyStr: rp.keyStr,
					row: clone(rp.row),
				})
		}
		await this.atomic(
			[CACHE_ROWS_STORE, CACHE_PENDING_STORE, CACHE_META_STORE, CACHE_STAGE_STORE],
			async (tx) => {
				const rowStore = tx.objectStore(CACHE_ROWS_STORE)
				const pendStore = tx.objectStore(CACHE_PENDING_STORE)
				const metaStore = tx.objectStore(CACHE_META_STORE)
				const ops: Promise<unknown>[] = []
				const prevRows = (await storeGetAll(rowStore)) as RowRec[]
				for (const r of prevRows)
					if (String(r.id).startsWith(`${part}\u0000`)) ops.push(storeDelete(rowStore, r.id))
				for (const rec of finalRows.values()) ops.push(storePut(rowStore, clone(rec)))
				const prevPend = (await storeGetAll(pendStore)) as PendingRec[]
				for (const p of prevPend)
					if (String(p.id).startsWith(`${part}\u0000`) && !keep.has(p.id))
						ops.push(storeDelete(pendStore, p.id))
				for (const rp of revisedPending ?? []) ops.push(storePut(pendStore, clone(rp)))
				ops.push(storePut(metaStore, clone(meta)))
				await Promise.all(ops)
			}
		)
	}
	async pull(): Promise<PullOutcome> {
		const part = this.part()
		return this.coordination.withLock(this.lockKey(), async () => {
			if (this.candidate?.partition === part && this.candidate.conflicts.length > 0)
				return {
					status: 'conflicted' as const,
					conflicts: clone(this.candidate.conflicts),
					cursor: (await this.ensureMeta(part)).cursor,
				}
			const meta = await this.ensureMeta(part)
			let cursor = meta.cursor
			let schemaGen = meta.schemaGeneration
			if (schemaGen !== this.descriptor.schemaGeneration) {
				cursor = null
				schemaGen = this.descriptor.schemaGeneration
			}
			try {
				const snapshot = cursor == null
				const snapshotRows = new Map<string, Record<string, unknown>[]>()
				const allChanges: CacheSyncRemoteChange[] = []
				let pageCursor: string | undefined
				let lastCursor: CacheSyncCursor | null = cursor
				do {
					const res = await this.options.transport.pull({
						storeId: this.descriptor.storeId,
						cursor: snapshot ? null : lastCursor,
						pageCursor,
						pageSize: 500,
					})
					validateCacheSyncPullResult(res)
					if (res.schemaGeneration !== this.descriptor.schemaGeneration)
						throw new CacheSyncResetError(
							`server schema generation '${res.schemaGeneration}' differs from local '${this.descriptor.schemaGeneration}'; full re-download required.`
						)
					lastCursor = res.nextCursor
					pageCursor = res.pageCursor
					for (const r of res.rows) {
						const arr = snapshotRows.get(r.table) ?? []
						arr.push(clone(r.row) as Record<string, unknown>)
						snapshotRows.set(r.table, arr)
					}
					if (res.changes) allChanges.push(...res.changes)
					for (const d of res.deletedKeys ?? [])
						allChanges.push({ table: d.table, key: d.key, row: null, changedAt: 0 })
					if (!snapshot) break
				} while (pageCursor)
				const pend = await this.pending(part)
				const conflicts = this.conflictsFor(allChanges, pend, part)
				if (conflicts.length > 0) {
					await this.publishCandidate(
						part,
						lastCursor as CacheSyncCursor,
						allChanges,
						snapshotRows,
						conflicts
					)
					return { status: 'conflicted', conflicts: clone(conflicts), cursor: meta.cursor }
				}
				await this.applyRemoteAtomically(
					part,
					lastCursor,
					snapshotRows,
					snapshot ? [] : allChanges,
					new Set()
				)
				this.candidate = null
				this.coordination.publish?.({
					type: 'cache-sync-done',
					partition: part,
					pov: this.povValue,
					origin: this.origin,
				})
				return { status: 'applied', conflicts: [], cursor: lastCursor }
			} catch (e) {
				if (e instanceof CacheSyncResetError) {
					// Stage a full re-download; pending survives for reconciliation.
					return this.redownload(part)
				}
				throw e
			}
		})
	}
	async redownload(part = this.part()): Promise<PullOutcome> {
		const snapshotRows = new Map<string, Record<string, unknown>[]>()
		let pageCursor: string | undefined
		let lastCursor: CacheSyncCursor | null = null
		let first = true
		try {
			do {
				const res = await this.options.transport.pull({
					storeId: this.descriptor.storeId,
					cursor: first ? null : lastCursor,
					pageCursor,
					pageSize: 500,
				})
				validateCacheSyncPullResult(res)
				lastCursor = res.nextCursor
				pageCursor = res.pageCursor
				first = false
				for (const r of res.rows) {
					const arr = snapshotRows.get(r.table) ?? []
					arr.push(clone(r.row) as Record<string, unknown>)
					snapshotRows.set(r.table, arr)
				}
			} while (pageCursor)
		} catch (e) {
			if (e instanceof CacheSyncResetError)
				return {
					status: 'reset-required',
					conflicts: [],
					cursor: (await this.meta(part))?.cursor ?? null,
				}
			throw e
		}
		const pend = await this.pending(part)
		const changes: CacheSyncRemoteChange[] = []
		for (const [table, rows] of snapshotRows)
			for (const r of rows) {
				const t = tableDescriptor(this.descriptor, table)
				changes.push({ table, key: keyOfRow(r, t), row: r, changedAt: 0 })
			}
		for (const p of pend)
			if (!changes.some((c) => c.table === p.table && cacheSyncKeyString(c.key) === p.keyStr))
				changes.push({ table: p.table, key: p.key, row: null, changedAt: 0 })
		const conflicts = this.conflictsFor(changes, pend, part).filter((c) => c.op !== 'insert')
		if (conflicts.length > 0) {
			await this.publishCandidate(
				part,
				lastCursor as CacheSyncCursor,
				changes,
				snapshotRows,
				conflicts
			)
			return {
				status: 'conflicted',
				conflicts: clone(conflicts),
				cursor: (await this.meta(part))?.cursor ?? null,
			}
		}
		await this.applyRemoteAtomically(
			part,
			lastCursor,
			snapshotRows,
			[],
			new Set(pend.map((p) => `${p.table} ${p.keyStr}`))
		)
		this.candidate = null
		return { status: 'applied', conflicts: [], cursor: lastCursor }
	}
	async resolve(resolutions: readonly Resolution[]): Promise<PullOutcome> {
		const part = this.candidate?.partition ?? this.part()
		return this.coordination.withLock(
			this.lockKey(this.candidate ? part.split('\u0000')[1] : undefined),
			async () => {
				const cand = this.candidate
				if (!cand)
					throw new Error('resolve() requires a conflicted candidate pull; run pull() first.')
				const pend = await this.pending(part)
				const byKey = new Map(pend.map((p) => [`${p.table} ${cacheSyncKeyString(p.key)}`, p]))
				// Decisions accumulate in the candidate across incremental resolve()
				// calls: an earlier choice is never silently discarded when a later
				// call finishes the remaining conflicts.
				for (const r of resolutions) {
					cand.decisions.set(`${r.table} ${cacheSyncKeyString(r.key)}`, clone(r))
				}
				const unresolved = cand.conflicts.filter(
					(c) => !cand.decisions.has(`${c.table} ${cacheSyncKeyString(c.key)}`)
				)
				const meta = await this.ensureMeta(part)
				if (unresolved.length > 0) {
					cand.conflicts = unresolved
					return { status: 'conflicted', conflicts: clone(unresolved), cursor: meta.cursor }
				}
				const keepPending = new Set<string>()
				const revisedPending: PendingRec[] = []
				for (const [k, r] of cand.decisions) {
					const pendRec = byKey.get(k)
					if (r.choice === 'local') {
						keepPending.add(k)
						if (pendRec)
							revisedPending.push({
								...pendRec,
								baseRow: cand.remoteBase.get(k) ?? pendRec.baseRow,
							})
					} else if (r.choice === 'replacement') {
						if (!r.row) throw new Error(`replacement resolution for ${k} requires a row.`)
						const t = tableDescriptor(this.descriptor, r.table)
						const row = { ...clone(r.row) } as Record<string, unknown>
						const key = keyOfRow(row, t)
						const m = await this.ensureMeta(part)
						revisedPending.push({
							id: recId(part, r.table, cacheSyncKeyString(key)),
							table: r.table,
							key,
							keyStr: cacheSyncKeyString(key),
							op: pendRec?.op === 'insert' ? 'insert' : 'update',
							row,
							fields: Object.keys(row).filter((f) => !t.keyColumns.includes(f)),
							...(pendRec?.creationRequestId
								? { creationRequestId: pendRec.creationRequestId }
								: {}),
							generation: m.generation + 1,
							baseRow: cand.remoteBase.get(k) ?? null,
						})
						keepPending.add(k)
					}
					// 'remote': pending for this key is dropped by omission from keepPending.
				}
				// Publish candidate state + acknowledged cursor + revised pendings
				// in ONE native transaction — a crash cannot advance the cursor past
				// an unpersisted replacement edit.
				const remoteChanges: CacheSyncRemoteChange[] = []
				for (const [table, rows] of cand.snapshotRows)
					for (const r of rows) {
						const t = tableDescriptor(this.descriptor, table)
						remoteChanges.push({ table, key: keyOfRow(r, t), row: clone(r), changedAt: 0 })
					}
				for (const c of cand.changes)
					if (
						!remoteChanges.some(
							(x) => x.table === c.table && cacheSyncKeyString(x.key) === cacheSyncKeyString(c.key)
						)
					)
						remoteChanges.push(clone(c))
				const isSnapshot = cand.snapshotRows.size > 0
				if (isSnapshot)
					await this.applyRemoteAtomically(
						part,
						cand.cursor,
						cand.snapshotRows,
						[],
						keepPending,
						revisedPending
					)
				else
					await this.applyRemoteAtomically(
						part,
						cand.cursor,
						new Map(),
						remoteChanges,
						keepPending,
						revisedPending
					)
				this.candidate = null
				this.coordination.publish?.({
					type: 'cache-sync-done',
					partition: part,
					pov: this.povValue,
					origin: this.origin,
				})
				return { status: 'applied', conflicts: [], cursor: cand.cursor }
			}
		)
	}

	async push(): Promise<PushOutcome> {
		const part = this.part()
		if (this.candidate?.partition === part)
			return {
				status: 'refused',
				conflicts: clone(this.candidate.conflicts),
				mappings: [],
				affected: 0,
			}
		return this.coordination.withLock(this.lockKey(), async () => {
			const pend = await this.pending(part)
			if (pend.length === 0)
				return { status: 'noop' as const, conflicts: [], mappings: [], affected: 0 }
			// Another tab may hold an unresolved candidate: re-check durable pending vs durable cursor by pulling first is caller's job; here we refuse when a RAM candidate exists in this tab.
			const meta = await this.ensureMeta(part)
			const submitted = pend.map((p) => ({ ...p, submittedGeneration: p.generation }))
			for (const p of submitted) p.submittedGeneration = p.generation
			const wire: CacheSyncChange[] = orderCacheSyncChanges(
				submitted.map((p) => ({
					table: p.table,
					key: p.key,
					op: p.op,
					...(p.row ? { row: clone(p.row) } : {}),
					fields: [...p.fields],
					...(p.creationRequestId ? { creationRequestId: p.creationRequestId } : {}),
					generation: p.generation,
				})),
				this.descriptor
			)
			let result: import('@linq.ts/core/cache-sync').CacheSyncPushResult
			try {
				result = await this.options.transport.push({
					storeId: this.descriptor.storeId,
					referenceCursor: meta.cursor,
					changes: wire,
				})
			} catch (e) {
				if (e instanceof CacheSyncResetError) {
					await this.redownload(part)
					return {
						status: 'refused' as const,
						conflicts: this.candidateConflicts,
						mappings: [],
						affected: 0,
					}
				}
				throw e
			}
			validateCacheSyncPushResult(result)
			if (result.status === 'refused') {
				const pre: CacheSyncRemoteChange[] = [...result.prePushChanges]
				const conflicts: CacheConflict[] = result.conflicts.map((c) => ({
					table: c.table,
					key: c.key,
					op: c.op,
					localRow: c.localRow ? clone(c.localRow) : null,
					remoteRow: c.remoteRow ? clone(c.remoteRow) : null,
					reason: c.reason,
				}))
				await this.publishCandidate(
					part,
					meta.cursor ?? '',
					pre,
					new Map(),
					conflicts.length
						? conflicts
						: result.conflicts.map((c) => ({
								table: c.table,
								key: c.key,
								op: c.op,
								localRow: c.localRow,
								remoteRow: c.remoteRow,
								reason: c.reason,
							}))
				)
				// Keep candidate cursor RAM-only: do not advance durable cursor.
				if (this.candidate && meta.cursor) this.candidate.cursor = meta.cursor
				return { status: 'refused' as const, conflicts, mappings: [], affected: 0 }
			}
			// Accepted: apply mappings + canonical rows + pre-push changes, clear only submitted generations.
			const metaNow = await this.ensureMeta(part)
			const pendNow = await this.pending(part)
			const submittedGen = new Map(submitted.map((p) => [p.id, p.generation]))
			const remaining = pendNow.filter((p) => !(submittedGen.get(p.id) === p.generation))
			const mappings = result.mappings ?? []
			const tempToServer = new Map<string, CacheSyncKey>()
			for (const m of mappings)
				tempToServer.set(`${m.table} ${cacheSyncKeyString(m.temporaryKey)}`, m.serverKey)
			const rowsNow = await this.rows(part)
			const finalRows = new Map<string, RowRec>()
			for (const r of rowsNow) finalRows.set(r.id, clone(r))
			for (const c of result.prePushChanges ?? []) {
				const id = recId(part, c.table, cacheSyncKeyString(c.key))
				const held = remaining.some(
					(p) => p.table === c.table && p.keyStr === cacheSyncKeyString(c.key)
				)
				if (held) continue
				if (c.row)
					finalRows.set(id, {
						id,
						table: c.table,
						key: c.key,
						keyStr: cacheSyncKeyString(c.key),
						row: clone(c.row),
					})
				else finalRows.delete(id)
			}
			for (const m of mappings) {
				const oldId = recId(part, m.table, cacheSyncKeyString(m.temporaryKey))
				const rec = finalRows.get(oldId)
				finalRows.delete(oldId)
				if (m.deleted) continue
				const baseRow = m.row ? clone(m.row) : rec ? clone(rec.row) : null
				if (baseRow) {
					const t = tableDescriptor(this.descriptor, m.table)
					const remapped = remapCacheSyncKeys(baseRow, mappings, this.descriptor, m.table)
					const k = cacheSyncKeyString(keyOfRow(remapped, t))
					finalRows.set(recId(part, m.table, k), {
						id: recId(part, m.table, k),
						table: m.table,
						key: keyOfRow(remapped, t),
						keyStr: k,
						row: remapped,
					})
				}
			}
			for (const a of result.acceptedRows ?? []) {
				const t = tableDescriptor(this.descriptor, a.table)
				const row = remapCacheSyncKeys(clone(a.row), mappings, this.descriptor, a.table)
				const k = cacheSyncKeyString(keyOfRow(row, t))
				finalRows.set(recId(part, a.table, k), {
					id: recId(part, a.table, k),
					table: a.table,
					key: keyOfRow(row, t),
					keyStr: k,
					row,
				})
			}
			// Remap remaining pending rows that reference temp keys.
			const remappedPending = remaining.map((p) => {
				if (p.row) {
					const r = remapCacheSyncKeys(clone(p.row), mappings, this.descriptor, p.table)
					const t = tableDescriptor(this.descriptor, p.table)
					const nk = keyOfRow(r, t)
					return {
						...p,
						row: r,
						key: nk,
						keyStr: cacheSyncKeyString(nk),
						id: recId(part, p.table, cacheSyncKeyString(nk)),
					}
				}
				const sk = tempToServer.get(`${p.table} ${p.keyStr}`)
				return sk
					? {
							...p,
							key: sk,
							keyStr: cacheSyncKeyString(sk),
							id: recId(part, p.table, cacheSyncKeyString(sk)),
						}
					: p
			})
			// Reapply still-pending (newer-generation) edits over canonical server
			// results: acknowledged values must never hide a newer local edit.
			for (const p of remappedPending) {
				const t = tableDescriptor(this.descriptor, p.table)
				if (p.op === 'delete' || !p.row) {
					const id = recId(part, p.table, p.keyStr)
					finalRows.delete(id)
					continue
				}
				const row = remapCacheSyncKeys(clone(p.row), [], this.descriptor, p.table)
				const k = cacheSyncKeyString(keyOfRow(row, t))
				finalRows.set(recId(part, p.table, k), {
					id: recId(part, p.table, k),
					table: p.table,
					key: keyOfRow(row, t),
					keyStr: k,
					row,
				})
			}
			metaNow.cursor = result.nextCursor
			await this.atomic([CACHE_ROWS_STORE, CACHE_PENDING_STORE, CACHE_META_STORE], async (tx) => {
				const rowStore = tx.objectStore(CACHE_ROWS_STORE)
				const pendStore = tx.objectStore(CACHE_PENDING_STORE)
				const ops: Promise<unknown>[] = []
				const prevRows = (await storeGetAll(rowStore)) as RowRec[]
				for (const r of prevRows)
					if (String(r.id).startsWith(`${part}\u0000`)) ops.push(storeDelete(rowStore, r.id))
				for (const rec of finalRows.values()) ops.push(storePut(rowStore, clone(rec)))
				const prevPend = (await storeGetAll(pendStore)) as PendingRec[]
				for (const p of prevPend)
					if (String(p.id).startsWith(`${part}\u0000`)) ops.push(storeDelete(pendStore, p.id))
				for (const p of remappedPending) ops.push(storePut(pendStore, clone(p)))
				ops.push(storePut(tx.objectStore(CACHE_META_STORE), clone(metaNow)))
				await Promise.all(ops)
			})
			this.candidate = null
			this.coordination.publish?.({
				type: 'cache-sync-done',
				partition: part,
				pov: this.povValue,
				origin: this.origin,
			})
			return {
				status: 'accepted' as const,
				conflicts: [],
				mappings: clone(mappings) as CacheSyncIdMapping[],
				affected: result.affected,
			}
		})
	}
	async sync(): Promise<{ pull: PullOutcome; push: PushOutcome }> {
		const p = await this.pull()
		if (p.status === 'conflicted')
			return {
				pull: p,
				push: { status: 'refused', conflicts: p.conflicts, mappings: [], affected: 0 },
			}
		const push = await this.push()
		return { pull: p, push }
	}
	async describe(): Promise<import('@linq.ts/core/cache-sync').CacheSyncDescribeResult> {
		return this.options.transport.describe(this.descriptor.storeId)
	}
}

export class CachedTable<Entry extends object> extends ATable<Entry, string> {
	constructor(
		private readonly cache: BrowserCachedStore,
		private readonly tableName: string
	) {
		super()
	}
	get handle(): string {
		return this.tableName
	}
	get owner(): AExecutor<string> {
		return this.cache
	}
	get store(): AStore<string> {
		return this.cache
	}
	protected queryable(): Queryable<Entry> {
		return new CachedQueryable<Entry>(this.cache, this.tableName, []) as unknown as Queryable<Entry>
	}
}
type WrapFn = (q: any) => any
class CachedQueryable<Entry> {
	readonly owner: object
	constructor(
		private readonly cache: BrowserCachedStore,
		private readonly table: string,
		private readonly wraps: WrapFn[]
	) {
		this.owner = cache
	}
	private async load(): Promise<any> {
		const rows = await this.cache.readTableRows<Entry>(this.table)
		let q: any = MemQueryable.from(
			{ [Symbol.iterator]: () => rowsGen(rows) } as Iterable<Entry>,
			this.cache
		)
		for (const w of this.wraps) q = w(q)
		return q
	}
	private chain(fn: WrapFn): any {
		return new CachedQueryable(this.cache, this.table, [...this.wraps, fn])
	}
	where(p: any): any {
		return this.chain((q: any) => q.where(p))
	}
	select(s: any): any {
		return this.chain((q: any) => q.select(s))
	}
	bind(v: any): any {
		return this.chain((q: any) => q.bind(v))
	}
	orderBy(s: any): any {
		return this.chain((q: any) => q.orderBy(s))
	}
	orderByDescending(s: any): any {
		return this.chain((q: any) => q.orderByDescending(s))
	}
	thenBy(s: any): any {
		return this.chain((q: any) => q.thenBy(s))
	}
	thenByDescending(s: any): any {
		return this.chain((q: any) => q.thenByDescending(s))
	}
	skip(n: number): any {
		return this.chain((q: any) => q.skip(n))
	}
	take(n: number): any {
		return this.chain((q: any) => q.take(n))
	}
	distinct(): any {
		return this.chain((q: any) => q.distinct())
	}
	reverse(): any {
		return this.chain((q: any) => q.reverse())
	}
	append(e: any): any {
		return this.chain((q: any) => q.append(e))
	}
	prepend(e: any): any {
		return this.chain((q: any) => q.prepend(e))
	}
	skipWhile(p: any): any {
		return this.chain((q: any) => q.skipWhile(p))
	}
	takeWhile(p: any): any {
		return this.chain((q: any) => q.takeWhile(p))
	}
	skipLast(n: number): any {
		return this.chain((q: any) => q.skipLast(n))
	}
	takeLast(n: number): any {
		return this.chain((q: any) => q.takeLast(n))
	}
	chunk(n: number): any {
		return this.chain((q: any) => q.chunk(n))
	}
	zip(a: any, b: any, c: any): any {
		return this.chain((q: any) => q.zip(a, b, c))
	}
	concat(a: any): any {
		return this.chain((q: any) => q.concat(a))
	}
	union(a: any): any {
		return this.chain((q: any) => q.union(a))
	}
	unionBy(a: any, b: any): any {
		return this.chain((q: any) => q.unionBy(a, b))
	}
	intersect(a: any): any {
		return this.chain((q: any) => q.intersect(a))
	}
	intersectBy(a: any, b: any): any {
		return this.chain((q: any) => q.intersectBy(a, b))
	}
	except(a: any): any {
		return this.chain((q: any) => q.except(a))
	}
	exceptBy(a: any, b: any): any {
		return this.chain((q: any) => q.exceptBy(a, b))
	}
	distinctBy(a: any): any {
		return this.chain((q: any) => q.distinctBy(a))
	}
	aggregateBy(a: any, b: any, c: any): any {
		return this.chain((q: any) => q.aggregateBy(a, b, c))
	}
	countBy(a: any): any {
		return this.chain((q: any) => q.countBy(a))
	}
	groupBy(a: any, b: any, c?: any): any {
		return this.chain((q: any) => q.groupBy(a, b, c))
	}
	groupJoin(a: any, b: any, c: any, d?: any): any {
		return this.chain((q: any) => q.groupJoin(a, b, c, d))
	}
	join(a: any, b: any, c: any, d?: any): any {
		return this.chain((q: any) => q.join(a, b, c, d))
	}
	selectMany(a: any): any {
		return this.chain((q: any) => q.selectMany(a))
	}
	defaultIfEmpty(d?: any): any {
		return this.chain((q: any) => q.defaultIfEmpty(d))
	}
	order(): any {
		return this.chain((q: any) => q.order())
	}
	orderDescending(): any {
		return this.chain((q: any) => q.orderDescending())
	}
	cast(a: any): any {
		return this.chain((q: any) => q.cast(a))
	}
	ofType(a: any): any {
		return this.chain((q: any) => q.ofType(a))
	}
	async toArray(): Promise<Entry[]> {
		return ((await this.load()) as Queryable<Entry>).toArray()
	}
	async toList(): Promise<Entry[]> {
		return this.toArray()
	}
	async *[Symbol.asyncIterator](): AsyncGenerator<Entry> {
		const rows = await this.cache.readTableRows<Entry>(this.table)
		let q: any = MemQueryable.from(
			{ [Symbol.iterator]: () => rowsGen(rows) } as Iterable<Entry>,
			this.cache
		)
		for (const w of this.wraps) q = w(q)
		for (const r of await q.toArray()) yield r as Entry
	}
	async first(p?: any): Promise<Entry> {
		return (await this.load()).first(p)
	}
	async firstOrDefault(p?: any, d?: any): Promise<Entry | null> {
		return (await this.load()).firstOrDefault(p, d)
	}
	async single(p?: any): Promise<Entry> {
		return (await this.load()).single(p)
	}
	async singleOrDefault(p?: any, d?: any): Promise<Entry | null> {
		return (await this.load()).singleOrDefault(p, d)
	}
	async last(p?: any): Promise<Entry> {
		return (await this.load()).last(p)
	}
	async lastOrDefault(p?: any, d?: any): Promise<Entry | null> {
		return (await this.load()).lastOrDefault(p, d)
	}
	async elementAt(i: number): Promise<Entry> {
		return (await this.load()).elementAt(i)
	}
	async elementAtOrDefault(i: number, d?: any): Promise<Entry | null> {
		return (await this.load()).elementAtOrDefault(i, d)
	}
	async any(p?: any): Promise<boolean> {
		return (await this.load()).any(p)
	}
	async all(p: any): Promise<boolean> {
		return (await this.load()).all(p)
	}
	async contains(v: any): Promise<boolean> {
		return (await this.load()).contains(v)
	}
	async count(p?: any): Promise<number> {
		return (await this.load()).count(p)
	}
	async longCount(p?: any): Promise<number> {
		return (await this.load()).longCount(p)
	}
	async sum(s?: any): Promise<number> {
		return (await this.load()).sum(s)
	}
	async avg(s?: any): Promise<number> {
		return (await this.load()).avg(s)
	}
	async average(s?: any): Promise<number> {
		return (await this.load()).average(s)
	}
	async min(): Promise<number>
	async min(s: any): Promise<number>
	async min(s?: any): Promise<number> {
		return (await this.load()).min(s)
	}
	async max(): Promise<number>
	async max(s: any): Promise<number>
	async max(s?: any): Promise<number> {
		return (await this.load()).max(s)
	}
	async minBy(k: any): Promise<Entry | null> {
		return (await this.load()).minBy(k)
	}
	async maxBy(k: any): Promise<Entry | null> {
		return (await this.load()).maxBy(k)
	}
	async aggregate(seed: any, f: any, r?: any): Promise<unknown> {
		return (await this.load()).aggregate(seed, f, r)
	}
	async sequenceEqual(a: any): Promise<boolean> {
		return (await this.load()).sequenceEqual(a)
	}
	async toDictionary(a: any, b?: any): Promise<any> {
		return (await this.load()).toDictionary(a, b)
	}
	async toLookup(a: any, b?: any): Promise<any> {
		return (await this.load()).toLookup(a, b)
	}
	async toHashSet(): Promise<Set<Entry>> {
		return (await this.load()).toHashSet()
	}
}
function* rowsGen<E>(rows: E[]): Generator<E> {
	yield* rows
}

function txDone(tx: {
	oncomplete: ((e: unknown) => void) | null
	onerror: ((e: unknown) => void) | null
	onabort: ((e: unknown) => void) | null
}): Promise<void> {
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve()
		tx.onerror = () => reject(new Error('IndexedDB transaction failed'))
		tx.onabort = () => reject(new Error('IndexedDB transaction aborted'))
	})
}
//__B4__
