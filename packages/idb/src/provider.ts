import {
	AExecutor,
	AStore,
	type ATable,
	assertReadableQueryable,
	assertWriteAllowed,
	type IterableRoot,
	MemQueryable,
	type Queryable,
	type QueryProvider,
	type Transaction,
	type WriteCommand,
	type WriteTarget,
} from '@linq.ts/core/provide'
import { runIdbCommand } from './cud'
import { closeDatabase, openDatabase } from './idb'
import { runSharedIdbTransaction, storeDelete, storePut } from './shared'
import { IndexedDbTable } from './table'
import type { IndexedDbConfig, IndexedDbDiagnostics } from './types'

function* rangeGen(start: number, count: number): Generator<number> {
	for (let i = 0; i < count; i++) yield start + i
}
function* repeatGen<T>(value: T, count: number): Generator<T> {
	for (let i = 0; i < count; i++) yield value
}

export class IndexedDbStore extends AStore<string> implements QueryProvider {
	get owner(): AExecutor<string> {
		return this
	}
	constructor(
		private readonly config: IndexedDbConfig,
		private readonly diagnostics?: IndexedDbDiagnostics
	) {
		super()
	}
	get __diagnostics(): IndexedDbDiagnostics | undefined {
		return this.diagnostics
	}
	get __config(): IndexedDbConfig {
		return this.config
	}
	from<Entry extends object>(storeName: string): IndexedDbTable<Entry>
	from<Entry>(storeName: never): Queryable<Entry>
	from<Entry>(storeName: string): IndexedDbTable<Entry & object> {
		return this.store<Entry & object>(storeName)
	}
	store<Entry extends object>(storeName: string): IndexedDbTable<Entry> {
		if (!this.config.stores[storeName])
			throw new Error(
				`IndexedDB store '${storeName}' is not declared in the provider schema (db '${this.config.dbName}'). Declare it under \`stores: { ${storeName}: { ... } }\`.`
			)
		return new IndexedDbTable<Entry>(this, this.config, storeName)
	}
	range(start: number, count: number): Queryable<number> {
		if (!Number.isInteger(start) || !Number.isInteger(count) || count < 0)
			throw new Error(
				`range(start, count) requires integers with count >= 0, got ${start}, ${count}`
			)
		return MemQueryable.from(
			{ [Symbol.iterator]: () => rangeGen(start, count) } as IterableRoot<number>,
			this.owner
		)
	}
	repeat<T>(value: T, count: number): Queryable<T> {
		if (!Number.isInteger(count) || count < 0)
			throw new Error(`repeat(value, count) requires count >= 0, got ${count}`)
		return MemQueryable.from(
			{ [Symbol.iterator]: () => repeatGen(value, count) } as IterableRoot<T>,
			this.owner
		)
	}
	empty<T>(): Queryable<T> {
		return MemQueryable.from([] as IterableRoot<T>, this.owner)
	}
	beginTransaction(): Promise<IndexedDbTransaction> {
		return Promise.resolve(new IndexedDbTransaction(this, this.config))
	}
	beginScopedTransaction(
		targets: readonly WriteTarget<object, string>[]
	): Promise<IndexedDbTransaction> {
		for (const target of targets) {
			if (target == null || typeof target !== 'object' || !('handle' in target)) {
				throw new Error('Transaction target must be a writable root with a handle.')
			}
			if (target.owner !== this.owner) {
				throw new Error('Write target belongs to another CUD executor.')
			}
		}
		return Promise.resolve(new IndexedDbTransaction(this, this.config))
	}
	protected async doExecute<Target extends object, Source>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'count'
	): Promise<number>
	protected async doExecute<Target extends object, Source>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'rows'
	): Promise<readonly Target[]>
	protected async doExecute<Target extends object, Source>(
		target: WriteTarget<Target, string>,
		command: WriteCommand<Target, Source>,
		result: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		this.guardTarget(target as ATable<Target, string>, command)
		if (command.kind === 'mergeFrom') assertReadableQueryable(command.source, 'mergeFrom')
		return runIdbCommand(this.config, target, command, result) as Promise<
			number | readonly Target[]
		>
	}
	override async execute<Target extends object, Source>(
		target: ATable<Target, string>,
		command: WriteCommand<Target, Source>
	): Promise<number> {
		this.guardTarget(target, command)
		if (command.kind === 'mergeFrom') assertReadableQueryable(command.source, 'mergeFrom')
		return runIdbCommand(this.config, target, command, 'count') as Promise<number>
	}
	private guardTarget<Target extends object, Source>(
		t: ATable<Target, string>,
		c: WriteCommand<Target, Source>
	): void {
		const store: AStore<string> = t.store
		if (store !== (this as unknown as AStore<string>) || t.owner !== this.owner)
			throw new Error('Write target belongs to another CUD executor.')
		assertWriteAllowed(c)
	}
}
interface StagedEntry {
	keyVal: unknown
	row: Record<string, unknown> | null
	dirty: boolean
}
interface StagedStore {
	order: string[]
	entries: Map<string, StagedEntry>
}
function cloneRec(row: unknown): Record<string, unknown> {
	const sc = (globalThis as { structuredClone?: <T>(v: T) => T }).structuredClone
	return (typeof sc === 'function' ? sc(row) : JSON.parse(JSON.stringify(row))) as Record<
		string,
		unknown
	>
}
function keyValOf(
	row: Record<string, unknown>,
	decl: { keyPath?: string | string[] | null }
): unknown {
	const kp = decl.keyPath
	if (typeof kp === 'string') return row[kp]
	if (Array.isArray(kp)) return kp.map((k) => row[k])
	return undefined
}
function ks(v: unknown): string {
	return JSON.stringify(v) ?? 'undefined'
}

/**
 * Staged multi-store transaction: writes are planned against an in-memory
 * overlay of the declared stores (read-your-writes, rollback = discard) and
 * flushed at `commit()` inside ONE shared native readwrite transaction, so
 * rows across stores commit together or not at all. A late flush failure
 * aborts the native transaction and rejects `commit()`.
 */
export class IndexedDbTransaction extends AExecutor<string> implements Transaction<string> {
	private settled = false
	private readonly staged = new Map<string, StagedStore>()
	private readonly ready: Promise<void>
	constructor(
		private readonly parent: IndexedDbStore,
		private readonly config: IndexedDbConfig
	) {
		super()
		this.ready = this.preload()
		this.ready.catch(() => undefined)
	}
	private async preload(): Promise<void> {
		for (const name of Object.keys(this.config.stores)) this.stagedStore(name)
		// Baseline rows are read lazily per store on first touch (see ensureStore).
	}
	private stagedStore(name: string): StagedStore {
		let s = this.staged.get(name)
		if (!s) {
			s = { order: [], entries: new Map() }
			this.staged.set(name, s)
		}
		return s
	}
	private async ensureStore(name: string): Promise<StagedStore> {
		await this.ready
		const s = this.stagedStore(name)
		if ((s as unknown as { _loaded?: boolean })._loaded) return s
		const db = await openDatabase(this.config)
		try {
			if (!db.objectStoreNames.contains(name)) return s
			const tx = db.transaction(name, 'readonly')
			const store = tx.objectStore(name)
			const rows = await new Promise<{ k: unknown; v: unknown }[]>((resolve, reject) => {
				const out: { k: unknown; v: unknown }[] = []
				const req = store.openCursor()
				req.onsuccess = (ev) => {
					const cur = ev.target.result
					if (!cur) {
						resolve(out)
						return
					}
					out.push({ k: cur.primaryKey, v: cur.value })
					cur.continue()
				}
				req.onerror = (ev) => reject(ev.target.error ?? new Error('IndexedDB cursor failed'))
			})
			const decl = this.config.stores[name] ?? {}
			for (const { k, v } of rows) {
				const row = cloneRec(v)
				const kv = keyValOf(row, decl) ?? k
				const id = ks(kv)
				s.entries.set(id, { keyVal: kv, row, dirty: false })
				s.order.push(id)
			}
		} finally {
			closeDatabase(db)
		}
		;(s as unknown as { _loaded?: boolean })._loaded = true
		;(s as unknown as { _baseline?: Set<string> })._baseline = new Set(s.order)
		return s
	}
	private rowsOf(s: StagedStore): Record<string, unknown>[] {
		const out: Record<string, unknown>[] = []
		for (const id of s.order) {
			const e = s.entries.get(id)
			if (e?.row) out.push(e.row)
		}
		return out
	}
	get owner(): AExecutor<string> {
		return this.parent.owner
	}
	query<Entry extends object>(target: WriteTarget<Entry, string>): Queryable<Entry> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		if (target.owner !== this.owner)
			throw new Error('Write target belongs to another CUD executor.')
		const name = target.handle
		void this.ensureStore(name)
		const self = this
		const live = {
			[Symbol.iterator]: function* (): Generator<Entry> {
				if (self.settled) throw new Error('Transaction has already been committed or rolled back.')
				const s = self.stagedStore(name)
				for (const r of self.rowsOf(s)) yield cloneRec(r) as Entry
			},
		}
		return MemQueryable.from(live as Iterable<Entry>, this.owner) as Queryable<Entry>
	}
	protected doExecute<Target extends object, Source>(
		t: WriteTarget<Target, string>,
		c: WriteCommand<Target, Source>,
		r: 'count'
	): Promise<number>
	protected doExecute<Target extends object, Source>(
		t: WriteTarget<Target, string>,
		c: WriteCommand<Target, Source>,
		r: 'rows'
	): Promise<readonly Target[]>
	protected async doExecute<Target extends object, Source>(
		t: WriteTarget<Target, string>,
		c: WriteCommand<Target, Source>,
		r: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		if (t.owner !== this.owner) throw new Error('Write target belongs to another CUD executor.')
		assertWriteAllowed(c)
		const name = t.handle
		const decl = this.config.stores[name]
		if (!decl)
			throw new Error(
				`IndexedDB store '${name}' is not declared in the provider schema (db '${this.config.dbName}').`
			)
		if (decl.keyPath == null)
			throw new Error(
				`IndexedDB transaction works on keyPath stores only; store '${name}' has no keyPath. Use runSharedIdbTransaction for out-of-line keys.`
			)
		const s = await this.ensureStore(name)
		const baseline = (s as unknown as { _baseline?: Set<string> })._baseline ?? new Set<string>()
		const stagePut = (row: Record<string, unknown>): void => {
			const kv = keyValOf(row, decl)
			const id = ks(kv)
			const ex = s.entries.get(id)
			if (ex?.row) throw new Error(`IndexedDB insert failed (duplicate key ${id})`)
			if (ex) {
				ex.row = cloneRec(row)
				ex.dirty = true
			} else {
				s.entries.set(id, { keyVal: kv, row: cloneRec(row), dirty: true })
				s.order.push(id)
			}
		}
		const stageDelete = (id: string): void => {
			const ex = s.entries.get(id)
			if (!ex) return
			if (!baseline.has(id)) {
				s.entries.delete(id)
				s.order = s.order.filter((x) => x !== id)
			} else {
				ex.row = null
				ex.dirty = true
			}
		}
		const patchRow = (row: Record<string, unknown>, patch: unknown): void => {
			for (const [k, v] of Object.entries(patch as Record<string, unknown>))
				if (v !== undefined) row[k] = v
		}
		const predOf = (m: unknown): ((row: Record<string, unknown>) => boolean) => {
			if (typeof m === 'function') return (row) => (m as (r: unknown) => boolean)(cloneRec(row))
			return (row) =>
				Object.entries(m as Record<string, unknown>).every(
					([k, w]) => w === undefined || JSON.stringify(row[k]) === JSON.stringify(w)
				)
		}
		if (c.kind === 'insert') {
			for (const row of c.rows) stagePut(cloneRec(row) as Record<string, unknown>)
			return r === 'count' ? c.rows.length : c.rows.map((x) => cloneRec(x) as Target)
		}
		if (c.kind === 'update' || c.kind === 'delete' || c.kind === 'upsert') {
			const pred = predOf((c as { match: unknown }).match)
			const hits = s.order.filter((id) => {
				const e = s.entries.get(id)
				return !!e?.row && pred(e.row)
			})
			if (c.kind === 'update') {
				if (c.expected === 'one' && hits.length !== 1)
					throw new Error(`Expected exactly one row for update, but ${hits.length} rows matched.`)
				const out: Target[] = []
				for (const id of hits) {
					const e = s.entries.get(id) as StagedEntry
					const patch =
						typeof c.patch === 'function'
							? (c.patch as (r: unknown) => object)(cloneRec(e.row))
							: c.patch
					patchRow(e.row as Record<string, unknown>, patch)
					e.dirty = true
					out.push(cloneRec(e.row) as Target)
				}
				return r === 'count' ? out.length : out
			}
			if (c.kind === 'delete') {
				if (c.expected === 'one' && hits.length !== 1)
					throw new Error(`Expected exactly one row for delete, but ${hits.length} rows matched.`)
				const removed = hits.map((id) => cloneRec(s.entries.get(id)?.row) as Target)
				for (const id of hits) stageDelete(id)
				return r === 'count' ? removed.length : removed
			}
			if (hits.length > 0) {
				const e = s.entries.get(hits[0] as string) as StagedEntry
				const patch =
					typeof c.patch === 'function'
						? (c.patch as (r: unknown) => object)(cloneRec(e.row))
						: c.patch
				patchRow(e.row as Record<string, unknown>, patch)
				e.dirty = true
				return r === 'count' ? 1 : [cloneRec(e.row) as Target]
			}
			stagePut(cloneRec(c.insert) as Record<string, unknown>)
			return r === 'count' ? 1 : [cloneRec(c.insert) as Target]
		}
		if (c.kind === 'mergeFrom' || c.kind === 'deleteFrom') {
			assertReadableQueryable(c.source, c.kind)
			const sync = (c.source as unknown as { syncQueryable?: { toArray(): unknown } }).syncQueryable
			const raw: unknown =
				sync !== undefined
					? sync.toArray()
					: await (c.source as unknown as { toArray(): Promise<unknown> }).toArray()
			if (
				raw == null ||
				typeof raw !== 'object' ||
				typeof (raw as Iterable<unknown>)[Symbol.iterator] !== 'function'
			)
				throw new Error(`${c.kind} source must be enumerable before changing the target.`)
			const sourceRows = [...(raw as Iterable<unknown>)].map((x) => cloneRec(x))
			if (c.kind === 'deleteFrom') {
				const hits = new Set<string>()
				for (const id of s.order) {
					const e = s.entries.get(id)
					if (
						e?.row &&
						sourceRows.some((sr) =>
							(c.match as (t: unknown, x: unknown) => boolean)(cloneRec(e.row), cloneRec(sr))
						)
					)
						hits.add(id)
				}
				if (this.rowsOf(s).length > 0 && hits.size === this.rowsOf(s).length && !c.allowFullTable)
					throw new Error(
						'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
					)
				if (c.expected === 'one' && hits.size !== 1)
					throw new Error(`Expected exactly one row for deleteFrom, but ${hits.size} rows matched.`)
				const removed = [...hits].map((id) => cloneRec(s.entries.get(id)?.row) as Target)
				for (const id of hits) stageDelete(id)
				return r === 'count' ? removed.length : removed
			}
			const claimed = new Set<string>()
			const affected: Target[] = []
			for (let i = 0; i < sourceRows.length; i++) {
				const sr = sourceRows[i] as Record<string, unknown>
				let hitId: string | null = null
				for (const id of s.order) {
					const e = s.entries.get(id)
					if (!e?.row) continue
					if ((c.match as (t: unknown, x: unknown) => boolean)(cloneRec(e.row), cloneRec(sr))) {
						if (hitId)
							throw new Error(
								`mergeFrom source row ${i} matches multiple target rows; refusing to change the target.`
							)
						if (claimed.has(id))
							throw new Error(
								'mergeFrom target row matched by multiple source rows; refusing to change the target.'
							)
						hitId = id
					}
				}
				if (!hitId) {
					if (c.whenNotMatched) {
						const ins = cloneRec(c.whenNotMatched(cloneRec(sr) as never)) as Record<string, unknown>
						stagePut(ins)
						affected.push(cloneRec(ins) as Target)
					}
					continue
				}
				claimed.add(hitId)
				if (c.whenMatched) {
					const e = s.entries.get(hitId) as StagedEntry
					patchRow(
						e.row as Record<string, unknown>,
						c.whenMatched(cloneRec(e.row) as never, cloneRec(sr) as never)
					)
					e.dirty = true
					affected.push(cloneRec(e.row) as Target)
				}
			}
			return r === 'count' ? affected.length : affected
		}
		throw new Error(`unsupported IndexedDB transaction command '${(c as { kind: string }).kind}'`)
	}
	async commit(): Promise<void> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		this.settled = true
		const touched: string[] = []
		for (const [name, s] of this.staged) {
			if ([...s.entries.values()].some((e) => e.dirty)) touched.push(name)
		}
		if (touched.length === 0) return
		await runSharedIdbTransaction(this.config, touched, async (tx) => {
			const ops: Promise<unknown>[] = []
			for (const name of touched) {
				const s = this.staged.get(name) as StagedStore
				const store = tx.objectStore(name)
				const inline = (this.config.stores[name]?.keyPath ?? null) != null
				for (const e of s.entries.values()) {
					if (!e.dirty) continue
					ops.push(
						e.row
							? storePut(store, cloneRec(e.row), inline ? undefined : e.keyVal)
							: storeDelete(store, e.keyVal)
					)
				}
			}
			await Promise.all(ops)
		})
	}
	async rollback(): Promise<void> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		this.settled = true
		this.staged.clear()
	}
}
