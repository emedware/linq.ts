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
	newBatchRequestId,
	newCreationRequestId,
	orderCacheSyncChanges,
	remapCacheSyncKeys,
	tableDescriptor,
	validateCacheSyncDescriptor,
	validateCacheSyncPullResult,
	validateCacheSyncPushResult,
} from '@linq.ts/core/cache-sync'
import type { DurableBatchEnvelope } from '@linq.ts/core/durable-batches'
import {
	type AExecutor,
	AStore,
	ATable,
	assertReadableQueryable,
	assertWriteAllowed,
	type WriteCommand as CoreWriteCommand,
	cacheViewDependency,
	MemQueryable,
	mergeViewDependencies,
	opaqueViewDependency,
	publishViewSource,
	type Queryable,
	type Transaction,
	VIEW_SOURCE,
	type ViewDependency,
	type ViewSourceMeta,
	viewDependenciesOf,
	type WriteTarget,
} from '@linq.ts/core/provide'
import { DURABLE_JOURNAL_STORE, IdbDurableBatchStorage } from './durable-store'
import { closeDatabase, type IdbDatabase, openDatabase } from './idb'
import { runSharedIdbTransaction, storeDelete, storeGet, storeGetAll, storePut } from './shared'
import type { IndexedDbConfig } from './types'

export const CACHE_META_STORE = '__cache_meta'
export const CACHE_ROWS_STORE = '__cache_rows'
export const CACHE_PENDING_STORE = '__cache_pending'
export const CACHE_STAGE_STORE = '__cache_stage'
export const CACHE_JOURNAL_STORE = DURABLE_JOURNAL_STORE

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
	/**
	 * Durable submission journal (add-durable-client-batches). Enabled by
	 * default when the config can hold the journal store (see
	 * `cachedDbConfig`, v3+). Pass `{ enabled: false }` for the legacy
	 * RAM-only submission behaviour.
	 */
	durable?: {
		enabled?: boolean
		batchRequestId?: () => string
		/** Completed journal records older than this are reclaimed after a successful push (default 7 days). */
		retentionMs?: number
	}
	/**
	 * Explicitly accept an endpoint that advertises
	 * `consistencyScope: 'participating-apps'` (e.g. Google Sheets): pushes
	 * then rely on the shared coordinator's exclusion, and human edits
	 * outside it are observed at scan time instead of being excluded.
	 * Without this opt-in, `push()` rejects with an actionable capability
	 * error before dispatch. Pulls are unaffected.
	 */
	allowParticipatingAppConsistency?: boolean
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
	resetRequired?: boolean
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
export function cachedDbConfig(dbName: string, version = 3): IndexedDbConfig {
	return {
		dbName,
		version,
		stores: {
			[CACHE_ROWS_STORE]: { keyPath: 'id' },
			[CACHE_PENDING_STORE]: { keyPath: 'id' },
			[CACHE_META_STORE]: { keyPath: 'partition' },
			[CACHE_STAGE_STORE]: { keyPath: 'id' },
			[CACHE_JOURNAL_STORE]: { keyPath: 'requestId' },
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
	status: 'applied' | 'conflicted' | 'reset-required' | 'reconciliation-required'
	conflicts: CacheConflict[]
	cursor: CacheSyncCursor | null
}
export interface PushOutcome {
	status: 'accepted' | 'refused' | 'noop' | 'reconciliation-required'
	conflicts: CacheConflict[]
	mappings: CacheSyncIdMapping[]
	affected: number
	/** Durable journal request id when this outcome involves a journaled submission. */
	requestId?: string
	reconciliationNote?: string
}
export interface Resolution {
	table: string
	key: CacheSyncKey
	choice: 'remote' | 'local' | 'replacement'
	row?: Record<string, unknown>
}

/**
 * Observable sync status snapshot (`getStatus`/`subscribeStatus`, task 1.1).
 * `pendingCount` and the durable fields are derived from IndexedDB state;
 * `syncing`, `lastSyncAt`, `lastOutcome`/`lastError`, and the candidate-derived
 * `conflictPending` are RAM state of this tab's store instance (reload-derived
 * status still reports durable pending/cursor truth — see `cursor`).
 */
export interface CacheStatusSnapshot {
	partition: string
	pov: string
	pendingCount: number
	/** Monotonic RAM counter incremented on local writes (drives debounced push without false triggers). */
	pendingRevision: number
	syncing: boolean
	lastSyncAt: number | null
	lastOutcome: string | null
	lastError: string | null
	conflictPending: boolean
	conflictCount: number
	resetRequired: boolean
	/** Durable journal state for the partition when a submission is unresolved (add-durable-client-batches). */
	durableState: string | null
	cursor: CacheSyncCursor | null
}
export type CacheStatusListener = (status: CacheStatusSnapshot) => void
/** Storage estimate shape mirroring `navigator.storage.estimate()`. */
export interface CacheStorageEstimate {
	usage: number | null
	quota: number | null
}

async function cacheValueEqual(
	a: unknown,
	b: unknown,
	seen: Map<object, object> = new Map()
): Promise<boolean> {
	if (Object.is(a, b)) return true
	if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
	if (a instanceof Date || b instanceof Date) {
		return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime())
	}
	if (a instanceof RegExp || b instanceof RegExp) {
		return (
			a instanceof RegExp && b instanceof RegExp && a.source === b.source && a.flags === b.flags
		)
	}
	const isBlob = (value: unknown): value is Blob =>
		value !== null &&
		typeof value === 'object' &&
		typeof (value as Blob).arrayBuffer === 'function' &&
		typeof (value as Blob).size === 'number' &&
		typeof (value as Blob).type === 'string'
	if (isBlob(a) || isBlob(b)) {
		if (!isBlob(a) || !isBlob(b) || a.size !== b.size || a.type !== b.type) return false
		const ab = new Uint8Array(await a.arrayBuffer())
		const bb = new Uint8Array(await b.arrayBuffer())
		return ab.length === bb.length && ab.every((value, index) => value === bb[index])
	}
	const bytes = (value: ArrayBuffer | ArrayBufferView): Uint8Array =>
		value instanceof ArrayBuffer
			? new Uint8Array(value)
			: new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
	if (a instanceof ArrayBuffer || b instanceof ArrayBuffer) {
		if (!(a instanceof ArrayBuffer) || !(b instanceof ArrayBuffer)) return false
		const ab = bytes(a)
		const bb = bytes(b)
		return ab.length === bb.length && ab.every((value, index) => value === bb[index])
	}
	if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
		if (!ArrayBuffer.isView(a) || !ArrayBuffer.isView(b)) return false
		if (a.constructor !== b.constructor) return false
		const av = bytes(a as ArrayBufferView)
		const bv = bytes(b as ArrayBufferView)
		return av.length === bv.length && av.every((value, index) => value === bv[index])
	}
	const prior = seen.get(a)
	if (prior !== undefined) return prior === b
	seen.set(a, b)
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
		for (let index = 0; index < a.length; index++) {
			if (!(await cacheValueEqual(a[index], b[index], seen))) return false
		}
		return true
	}
	if (a instanceof Map || b instanceof Map) {
		if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false
		const unmatched = [...b.entries()]
		for (const [key, value] of a) {
			let matched = -1
			for (let index = 0; index < unmatched.length; index++) {
				const [otherKey, otherValue] = unmatched[index]!
				// Keep ancestor cycles, but never leak speculative pairs to another candidate.
				const candidate = new Map(seen)
				if (
					(await cacheValueEqual(key, otherKey, candidate)) &&
					(await cacheValueEqual(value, otherValue, candidate))
				) {
					matched = index
					break
				}
			}
			if (matched === -1) return false
			unmatched.splice(matched, 1)
		}
		return true
	}
	if (a instanceof Set || b instanceof Set) {
		if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false
		const unmatched = [...b]
		for (const value of a) {
			let matched = unmatched.indexOf(value)
			if (matched === -1) {
				for (let index = 0; index < unmatched.length; index++) {
					if (await cacheValueEqual(value, unmatched[index], new Map(seen))) {
						matched = index
						break
					}
				}
			}
			if (matched === -1) return false
			unmatched.splice(matched, 1)
		}
		return true
	}
	const ak = Object.keys(a)
	const bk = Object.keys(b)
	if (ak.length !== bk.length) return false
	for (const key of ak) {
		if (!Object.hasOwn(b, key)) return false
		if (
			!(await cacheValueEqual(
				(a as Record<string, unknown>)[key],
				(b as Record<string, unknown>)[key],
				seen
			))
		)
			return false
	}
	return true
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
	/** Persisted ownership generation for journal transitions (takeover bumps it). */
	private ownerGeneration = 1
	private readonly coordination: CacheCoordination
	private readonly dbConfig: IndexedDbConfig
	// --- observable status (add-auto-cache-sync 1.1) ---
	private readonly statusListeners = new Set<CacheStatusListener>()
	private readonly statusDirtyPartitions = new Set<string>()
	private statusScheduled = false
	private readonly statusSyncingByPart = new Map<string, number>()
	private readonly statusLastSyncAtByPart = new Map<string, number>()
	private readonly statusLastOutcomeByPart = new Map<string, string>()
	private readonly statusLastErrorByPart = new Map<string, string>()
	private readonly statusPendingRevisionByPart = new Map<string, number>()
	private statusCache = new Map<string, CacheStatusSnapshot>()
	constructor(
		dbConfig: IndexedDbConfig,
		private readonly descriptor: CacheSyncStoreDescriptor,
		private readonly options: CachedStoreOptions
	) {
		super()
		// Ensure the durable journal store exists in the effective config
		// (v3); existing databases upgrade in place, pending edits survive.
		this.dbConfig = {
			...dbConfig,
			version: Math.max(dbConfig.version ?? 2, 3),
			stores: { ...dbConfig.stores, [CACHE_JOURNAL_STORE]: { keyPath: 'requestId' } },
		}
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
	/** Public: cross-tab coordination seam (auto-sync leader election reuses it). */
	get __coordination(): CacheCoordination {
		return this.coordination
	}
	setPOV(pov: string): void {
		const previous = this.povValue
		this.povValue = pov
		void this.getStatus(this.part(pov))
			.then(() => this.notifyStatus(this.part(pov)))
			.catch(() => this.notifyStatus(this.part(pov)))
		if (previous !== pov) {
			for (const table of this.descriptor.tables) publishViewSource(this, table.table)
		}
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
	/** Partition-bound lock key: safe when a pinned operation runs after a POV switch. */
	private lockKeyForPart(partition: string): string {
		return `linq-cache-sync:${partition}`
	}
	private povOf(partition: string): string {
		return partition.split('\u0000')[1] ?? this.povValue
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
	// ---- durable journal helpers (add-durable-client-batches) ----
	private get durableEnabled(): boolean {
		return this.options.durable?.enabled !== false
	}
	private journalStorage(): IdbDurableBatchStorage {
		return new IdbDurableBatchStorage(this.dbConfig, { journalStore: CACHE_JOURNAL_STORE })
	}
	private async journalRecord(part = this.part()): Promise<DurableBatchEnvelope | null> {
		if (!this.durableEnabled) return null
		{
			const all = await this.journalStorage().list({
				storeId: this.descriptor.storeId,
				pov: this.povOf(part),
			})
			return (
				all.find(
					(e) =>
						e.state === 'prepared' ||
						e.state === 'possibly-sent' ||
						e.state === 'acknowledged-awaiting-application' ||
						e.state === 'reconciliation-required'
				) ?? null
			)
			// Storage failures propagate: callers must not mistake them for
			// "no unresolved submission" (persistence failure prevents dispatch).
		}
	}
	/** Public: current unresolved durable submission for the active POV, if any. */
	async durableSubmission(): Promise<DurableBatchEnvelope | null> {
		return this.journalRecord()
	}
	/**
	 * Recover an unresolved durable submission before any new push/pull
	 * advances the reference. Replay-capable endpoints return the original
	 * terminal result; unsupported uncertain outcomes become
	 * reconciliation-required (never blindly resent).
	 */
	async recoverDurable(part?: string): Promise<PushOutcome> {
		const target = part ?? this.part()
		const record = await this.journalRecord(target)
		if (!record) return { status: 'noop', conflicts: [], mappings: [], affected: 0 }
		return this.coordination.withLock(this.lockKeyForPart(target), async () => {
			const current = await this.journalRecord(target)
			if (!current) return { status: 'noop' as const, conflicts: [], mappings: [], affected: 0 }
			return this.recoverDurableLocked(target, current)
		})
	}
	/** Recovery body; caller MUST hold the partition lock. */
	private async recoverDurableLocked(
		part: string,
		initial: DurableBatchEnvelope
	): Promise<PushOutcome> {
		{
			const current = initial
			if (current.state === 'acknowledged-awaiting-application' && current.resultJson) {
				const result = JSON.parse(
					current.resultJson
				) as import('@linq.ts/core/cache-sync').CacheSyncPushResult
				validateCacheSyncPushResult(result)
				if (result.status === 'accepted') {
					await this.applyAcceptedPush(part, result, current)
					return {
						status: 'accepted' as const,
						conflicts: [],
						mappings: clone(result.mappings) as CacheSyncIdMapping[],
						affected: result.affected,
						requestId: current.requestId,
					}
				}
				await this.finishRefusedJournal(part, current)
				return {
					status: 'refused' as const,
					conflicts: [],
					mappings: [],
					affected: 0,
					requestId: current.requestId,
				}
			}
			if (current.state === 'reconciliation-required')
				return {
					status: 'reconciliation-required' as const,
					conflicts: [],
					mappings: [],
					affected: 0,
					requestId: current.requestId,
					reconciliationNote: current.reconciliationNote,
				}
			let replay: import('@linq.ts/core/cache-sync').CacheSyncDescribeResult['replay']
			try {
				replay = (await this.options.transport.describe(this.descriptor.storeId)).replay
			} catch {
				replay = undefined
			}
			const req = JSON.parse(
				current.payloadJson
			) as import('@linq.ts/core/cache-sync').CacheSyncPushRequest
			if (!replay?.supported) {
				if (current.state === 'possibly-sent') {
					const storage = this.journalStorage()
					await storage.transition(
						current.requestId,
						{ state: current.state, ownerGeneration: current.ownerGeneration },
						{
							state: 'reconciliation-required',
							reconciliationNote:
								'outcome uncertain and endpoint offers no safe replay; explicit reconciliation required.',
						}
					)
					return {
						status: 'reconciliation-required' as const,
						conflicts: [],
						mappings: [],
						affected: 0,
						requestId: current.requestId,
						reconciliationNote:
							'outcome uncertain and endpoint offers no safe replay; explicit reconciliation required.',
					}
				}
				return this.dispatchJournaled(part, req, current, false)
			}
			return this.dispatchJournaled(part, req, current, true)
		}
	}
	/**
	 * Take over ownership of the unresolved submission (paused/crashed tab
	 * recovery): bumps the persisted ownerGeneration so the previous owner
	 * can no longer acknowledge. Returns the updated envelope.
	 */
	async takeoverDurable(part?: string): Promise<DurableBatchEnvelope | null> {
		const target = part ?? this.part()
		return this.coordination.withLock(this.lockKeyForPart(target), async () => {
			const record = await this.journalRecord(target)
			if (!record) return null
			const gen = Math.max(this.ownerGeneration, record.ownerGeneration + 1)
			this.ownerGeneration = gen
			return this.journalStorage().transition(
				record.requestId,
				{ state: record.state, ownerGeneration: record.ownerGeneration },
				{ ownerGeneration: gen }
			)
		})
	}
	/** Explicit reconciliation after an uncertain outcome: retain local edits, drop the journal record WITHOUT claiming remote rollback. */
	async discardDurableSubmission(
		note = 'discarded after explicit reconciliation; remote effects are NOT rolled back by this local action.'
	): Promise<void> {
		const record = await this.journalRecord()
		if (!record) return
		await this.journalStorage().transition(
			record.requestId,
			{ state: record.state, ownerGeneration: record.ownerGeneration },
			{ state: 'completed', reconciliationNote: note }
		)
		const discPart = this.part()
		await this.getStatus(discPart).catch(() => undefined)
		this.notifyStatus(discPart)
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
		const pov = this.povOf(part)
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
	private async changedTables(before: RowRec[], after: Map<string, RowRec>): Promise<string[]> {
		const tables = new Set<string>()
		const beforeMap = new Map(before.map((rec) => [rec.id, rec]))
		for (const [id, prev] of beforeMap) {
			const next = after.get(id)
			if (!next || next.table !== prev.table || !(await cacheValueEqual(next.row, prev.row)))
				tables.add(prev.table)
		}
		for (const [id, next] of after) {
			if (!beforeMap.has(id)) tables.add(next.table)
		}
		return [...tables]
	}
	private publishTables(part: string, tables: Iterable<string>): void {
		if (part !== this.part()) return
		for (const table of new Set(tables)) publishViewSource(this, table)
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
	/** Purge ALL durable state for exactly one partition in one shared native transaction (task 1.2); other partitions untouched, next pull bootstraps. */
	async resetPartition(part?: string): Promise<void> {
		const partition = part ?? this.part()
		const pov = this.povOf(partition)
		const purged = await this.rows(partition)
		await runSharedIdbTransaction(
			this.dbConfig,
			[
				CACHE_ROWS_STORE,
				CACHE_PENDING_STORE,
				CACHE_STAGE_STORE,
				CACHE_META_STORE,
				CACHE_JOURNAL_STORE,
			],
			async (tx) => {
				const ops: Promise<unknown>[] = []
				const wipe = async (store: string, pred: (r: Record<string, any>) => boolean) => {
					const os = tx.objectStore(store)
					const all = (await storeGetAll(os)) as Record<string, any>[]
					for (const r of all) if (pred(r)) ops.push(storeDelete(os, r.id ?? r.requestId))
				}
				await wipe(CACHE_ROWS_STORE, (r) => String(r.id).startsWith(`${partition}\u0000`))
				await wipe(CACHE_PENDING_STORE, (r) => String(r.id).startsWith(`${partition}\u0000`))
				await wipe(CACHE_STAGE_STORE, (r) => String(r.id).startsWith(`${partition}\u0000`))
				const metaOs = tx.objectStore(CACHE_META_STORE)
				if ((await storeGet(metaOs, partition)) !== undefined)
					ops.push(storeDelete(metaOs, partition))
				await wipe(
					CACHE_JOURNAL_STORE,
					(r) => r.scope?.storeId === this.descriptor.storeId && r.scope?.pov === pov
				)
				await Promise.all(ops)
			}
		)
		if (this.candidate?.partition === partition) this.candidate = null
		await this.recordStatus('reset', { part: partition, clearReset: true })
		this.publishTables(
			partition,
			purged.map((r) => r.table)
		)
	}
	/** Storage estimate via `navigator.storage.estimate()`; rejects explicitly when unsupported (never fabricated numbers). */
	async storageEstimate(): Promise<CacheStorageEstimate> {
		const nav = (
			globalThis as {
				navigator?: { storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> } }
			}
		).navigator
		if (!nav?.storage || typeof nav.storage.estimate !== 'function')
			throw new Error(
				'storage estimation is unavailable on this platform (navigator.storage.estimate missing); refusing to report fabricated usage.'
			)
		const est = await nav.storage.estimate()
		return { usage: est.usage ?? null, quota: est.quota ?? null }
	}
	// --- observable status (add-auto-cache-sync 1.1) ---
	/** Current sync status for a partition (defaults to the active POV). Reads durable pending/cursor/journal state from IndexedDB, so status after a reload reflects stored truth, not only RAM. */
	async getStatus(part?: string): Promise<CacheStatusSnapshot> {
		const partition = part ?? this.part()
		const [pend, meta] = await Promise.all([this.pending(partition), this.meta(partition)])
		let durableState: string | null = null
		if (this.durableEnabled) {
			try {
				durableState = (await this.journalRecord(partition))?.state ?? null
			} catch {
				durableState = null
			}
		}
		const candidateHere = this.candidate?.partition === partition ? this.candidate : null
		const snapshot: CacheStatusSnapshot = {
			partition,
			pov: this.povOf(partition),
			pendingCount: pend.length,
			pendingRevision: this.statusPendingRevisionByPart.get(partition) ?? 0,
			syncing: (this.statusSyncingByPart.get(partition) ?? 0) > 0,
			lastSyncAt: this.statusLastSyncAtByPart.get(partition) ?? null,
			lastOutcome: this.statusLastOutcomeByPart.get(partition) ?? null,
			lastError: this.statusLastErrorByPart.get(partition) ?? null,
			conflictPending: candidateHere != null && candidateHere.conflicts.length > 0,
			conflictCount: candidateHere?.conflicts.length ?? 0,
			resetRequired: meta?.resetRequired === true,
			durableState,
			cursor: meta?.cursor ?? null,
		}
		this.statusCache.set(partition, snapshot)
		return clone(snapshot)
	}
	/** Cached last-built snapshot for a partition (sync path used by auto-sync). */
	peekStatus(part?: string): CacheStatusSnapshot | undefined {
		return this.statusCache.get(part ?? this.part())
	}
	/** Subscribe to status changes (coalesced per microtask, listener-isolated); returns unsubscribe. */
	subscribeStatus(listener: CacheStatusListener): () => void {
		this.statusListeners.add(listener)
		return () => {
			this.statusListeners.delete(listener)
		}
	}
	private notifyStatus(partition?: string): void {
		if (this.statusListeners.size === 0) return
		this.statusDirtyPartitions.add(partition ?? this.part())
		if (this.statusScheduled) return
		this.statusScheduled = true
		queueMicrotask(() => {
			this.statusScheduled = false
			if (this.statusDirtyPartitions.size === 0) return
			const parts = [...this.statusDirtyPartitions]
			this.statusDirtyPartitions.clear()
			for (const part of parts) {
				const snapshot = this.statusCache.get(part)
				if (!snapshot) continue
				for (const listener of [...this.statusListeners]) {
					try {
						listener(clone(snapshot))
					} catch {
						/* listener errors are isolated */
					}
				}
			}
		})
	}
	private async recordStatus(
		outcome: string | null,
		opts?: { error?: unknown; resetRequired?: boolean; clearReset?: boolean; part?: string }
	): Promise<void> {
		const part = opts?.part ?? this.part()
		if (opts?.clearReset || opts?.resetRequired) {
			const meta = await this.ensureMeta(part)
			if (meta.resetRequired !== !!opts.resetRequired) {
				meta.resetRequired = !!opts.resetRequired
				await this.saveMeta(meta)
			}
		}
		this.statusLastSyncAtByPart.set(part, this.options.now?.() ?? Date.now())
		if (outcome != null) this.statusLastOutcomeByPart.set(part, outcome)
		if (opts?.error != null)
			this.statusLastErrorByPart.set(part, String((opts.error as Error)?.message ?? opts.error))
		else if (outcome != null) this.statusLastErrorByPart.delete(part)
		try {
			await this.getStatus(part)
		} catch {
			/* status must never break the operation it observes */
		}
		this.notifyStatus(part)
	}
	private async recordOutcome(status: string, part?: string): Promise<void> {
		await this.recordStatus(status, {
			part,
			resetRequired: status === 'reset-required',
			clearReset: status === 'applied' || status === 'accepted',
		})
	}
	/** Local-write notification: refreshes pending count only — never touches last-sync outcome or reset state. */
	private async recordWrite(part?: string): Promise<void> {
		const target = part ?? this.part()
		this.statusPendingRevisionByPart.set(
			target,
			(this.statusPendingRevisionByPart.get(target) ?? 0) + 1
		)
		try {
			await this.getStatus(target)
		} catch {
			return
		}
		this.notifyStatus(target)
	}
	/** True while a pull/push/sync for this partition is in flight in this tab (manual-satisfaction seam). */
	syncInFlight(part?: string): boolean {
		return (this.statusSyncingByPart.get(part ?? this.part()) ?? 0) > 0
	}
	private async trackSync<T>(part: string, fn: () => Promise<T>): Promise<T> {
		this.statusSyncingByPart.set(part, (this.statusSyncingByPart.get(part) ?? 0) + 1)
		await this.getStatus(part).catch(() => undefined)
		this.notifyStatus(part)
		try {
			return await fn()
		} finally {
			this.statusSyncingByPart.set(part, Math.max(0, (this.statusSyncingByPart.get(part) ?? 1) - 1))
			await this.getStatus(part).catch(() => undefined)
			this.notifyStatus(part)
		}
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
		await this.recordWrite(part).catch(() => undefined)
		if (affected.length > 0) this.publishTables(part, [table])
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
		meta.schemaGeneration = this.descriptor.schemaGeneration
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
		this.publishTables(part, await this.changedTables(existing, finalRows))
	}
	async pull(part?: string): Promise<PullOutcome> {
		const target = part ?? this.part()
		return this.trackSync(target, async () =>
			this.pullImpl(target).then(
				async (o) => {
					await this.recordOutcome(o.status, target).catch(() => undefined)
					return o
				},
				async (e) => {
					await this.recordStatus(null, { error: e, part: target }).catch(() => undefined)
					throw e
				}
			)
		)
	}
	private async pullImpl(part: string): Promise<PullOutcome> {
		return this.coordination.withLock(this.lockKeyForPart(part), async () => {
			const unresolved = await this.journalRecord(part)
			if (unresolved && unresolved.state !== 'prepared') {
				// Uncertain submission: reconcile it first (replay/applied-awaiting
				// application) instead of advancing the reference baseline.
				throw new Error(
					`cache-sync pull blocked: durable submission '${unresolved.requestId}' is '${unresolved.state}'; call recoverDurable() or discardDurableSubmission() (explicit reconciliation) first.`
				)
			}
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
					if (snapshot) {
						for (const r of res.rows) {
							const arr = snapshotRows.get(r.table) ?? []
							arr.push(clone(r.row) as Record<string, unknown>)
							snapshotRows.set(r.table, arr)
						}
					}
					if (res.changes) allChanges.push(...res.changes)
					else if (!snapshot) {
						for (const r of res.rows) {
							const t = tableDescriptor(this.descriptor, r.table)
							allChanges.push({
								table: r.table,
								key: keyOfRow(r.row, t),
								row: clone(r.row) as Record<string, unknown>,
								changedAt: 0,
							})
						}
					}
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
				// Keep every pending edit not touched by a remote change (conflicting
				// keys already returned above): a pull must never discard durable
				// local edits merely because the remote side is unchanged.
				await this.applyRemoteAtomically(
					part,
					lastCursor,
					snapshotRows,
					snapshot ? [] : allChanges,
					new Set(pend.map((p) => `${p.table} ${p.keyStr}`))
				)
				this.candidate = null
				this.coordination.publish?.({
					type: 'cache-sync-done',
					partition: part,
					pov: this.povOf(part),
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
		const resolvedPart = this.candidate?.partition ?? this.part()
		return this.resolveImpl(resolutions).then(async (o) => {
			await this.recordOutcome(o.status, resolvedPart).catch(() => undefined)
			return o
		})
	}
	private async resolveImpl(resolutions: readonly Resolution[]): Promise<PullOutcome> {
		const part = this.candidate?.partition ?? this.part()
		return this.coordination.withLock(this.lockKeyForPart(part), async () => {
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
			// Preserve every current pending record that is not a conflict key:
			// local writes made while the conflict was pending (including writes
			// on keys touched remotely after the candidate was captured) must not
			// be silently dropped by resolve(); they stay pending and visible and
			// are reconciled on the next pull.
			const conflictKeys = new Set([
				...cand.conflicts.map((c) => `${c.table} ${cacheSyncKeyString(c.key)}`),
				...cand.decisions.keys(),
			])
			const keepPending = new Set<string>()
			const revisedPending: PendingRec[] = []
			for (const rec of pend) {
				const k = `${rec.table} ${rec.keyStr}`
				if (!conflictKeys.has(k)) {
					keepPending.add(k)
					revisedPending.push(rec)
				}
			}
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
					const keyStr = cacheSyncKeyString(key)
					const m = await this.ensureMeta(part)
					revisedPending.push({
						id: recId(part, r.table, keyStr),
						table: r.table,
						key,
						keyStr,
						op: pendRec?.op === 'insert' ? 'insert' : 'update',
						row,
						fields: Object.keys(row).filter((f) => !t.keyColumns.includes(f)),
						...(pendRec?.creationRequestId ? { creationRequestId: pendRec.creationRequestId } : {}),
						generation: m.generation + 1,
						baseRow: cand.remoteBase.get(k) ?? null,
					})
					// Same key replaces the existing pending record in place; a
					// replacement with a new key drops the old pending record.
					if (k === `${r.table} ${keyStr}`) keepPending.add(k)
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
				pov: this.povOf(part),
				origin: this.origin,
			})
			return { status: 'applied', conflicts: [], cursor: cand.cursor }
		})
	}

	async push(part?: string): Promise<PushOutcome> {
		const target = part ?? this.part()
		return this.trackSync(target, async () =>
			this.pushImpl(target).then(
				async (o) => {
					await this.recordOutcome(o.status, target).catch(() => undefined)
					return o
				},
				async (e) => {
					await this.recordStatus(null, { error: e, part: target }).catch(() => undefined)
					throw e
				}
			)
		)
	}
	private async pushImpl(part: string): Promise<PushOutcome> {
		if (this.candidate?.partition === part)
			return {
				status: 'refused',
				conflicts: clone(this.candidate.conflicts),
				mappings: [],
				affected: 0,
			}
		return this.coordination.withLock(this.lockKeyForPart(part), async () => {
			// F1: journal check/recovery INSIDE the partition lock. A second
			// tab/instance racing push() must not prepare a replacement
			// submission while one is unresolved.
			if (this.durableEnabled) {
				const existing = await this.journalRecord(part)
				if (existing) {
					const recovered = await this.recoverDurableLocked(part, existing)
					if (recovered.status !== 'noop') return recovered
					// recoverDurableLocked returned noop only when the record
					// vanished (concurrent discard/completion) — re-check below.
					const again = await this.journalRecord(part)
					if (again)
						return {
							status: 'reconciliation-required' as const,
							conflicts: [],
							mappings: [],
							affected: 0,
							requestId: again.requestId,
							reconciliationNote: `durable submission '${again.requestId}' is '${again.state}'; refusing to prepare a replacement.`,
						}
				}
			}
			const pend = await this.pending(part)
			if (pend.length === 0)
				return { status: 'noop' as const, conflicts: [], mappings: [], affected: 0 }
			const meta = await this.ensureMeta(part)
			const submitted = pend.map((x) => ({ ...x, submittedGeneration: x.generation }))
			for (const x of submitted) x.submittedGeneration = x.generation
			const wire: CacheSyncChange[] = orderCacheSyncChanges(
				submitted.map((x) => ({
					table: x.table,
					key: x.key,
					op: x.op,
					...(x.row ? { row: clone(x.row) } : {}),
					fields: [...x.fields],
					...(x.creationRequestId ? { creationRequestId: x.creationRequestId } : {}),
					generation: x.generation,
				})),
				this.descriptor
			)
			// Negotiate replay (additive): only journal a batchRequestId when
			// the endpoint advertises support; legacy endpoints keep the old shape.
			let replay: import('@linq.ts/core/cache-sync').CacheSyncDescribeResult['replay']
			let describeResult: import('@linq.ts/core/cache-sync').CacheSyncDescribeResult | undefined
			try {
				describeResult = await this.options.transport.describe(this.descriptor.storeId)
				replay = describeResult.replay
			} catch {
				replay = undefined
			}
			// Participating-app consistency (additive): an endpoint whose
			// guarantees cover only coordinated writers (e.g. Sheets) must be
			// explicitly accepted before pushes rely on that boundary.
			// Fail closed: when describe cannot confirm the scope, an
			// unacknowledged cache must not push (the caller may still
			// explicitly opt in, which covers unknown-scope endpoints).
			if (
				(describeResult?.consistencyScope === 'participating-apps' ||
					describeResult === undefined) &&
				this.options.allowParticipatingAppConsistency !== true
			) {
				throw new Error(
					describeResult === undefined
						? `cache-sync push rejected: could not confirm consistency scope for endpoint '${this.descriptor.storeId}' (describe failed); refusing to push without explicit acceptance. Pass { allowParticipatingAppConsistency: true } to BrowserCachedStore options to accept unknown-scope endpoints.`
						: `cache-sync push rejected: endpoint '${this.descriptor.storeId}' advertises consistencyScope 'participating-apps' (conflict exclusion covers participating application writers only; human edits outside the coordinator are observed, not excluded). ` +
								`Pass { allowParticipatingAppConsistency: true } to BrowserCachedStore options to accept this boundary.`
				)
			}
			// Capability gate (additive): an endpoint advertising push:false
			// refuses pushes before dispatch.
			if (describeResult?.capabilities?.push === false) {
				throw new Error(
					`cache-sync push rejected: endpoint '${this.descriptor.storeId}' advertises capabilities.push=false and cannot accept pushes with whole-batch guarantees.`
				)
			}
			const req: import('@linq.ts/core/cache-sync').CacheSyncPushRequest = {
				storeId: this.descriptor.storeId,
				referenceCursor: meta.cursor,
				changes: wire,
				...(replay?.supported
					? {
							batchRequestId: this.options.durable?.batchRequestId?.() ?? newBatchRequestId(),
							replayEpoch: replay.replayEpoch,
							replayToken: replay.replayToken,
						}
					: {}),
			}
			if (!this.durableEnabled) return this.pushLegacy(part, req, submitted, meta, wire)
			const requestId = req.batchRequestId ?? newBatchRequestId()
			// Legacy endpoints: journal the request id for local recovery
			// bookkeeping but do NOT send a batchRequestId without a
			// negotiated replay epoch (validator would reject the pairing).
			const wireReq: import('@linq.ts/core/cache-sync').CacheSyncPushRequest = replay?.supported
				? {
						...req,
						batchRequestId: requestId,
						replayEpoch: req.replayEpoch ?? replay.replayEpoch,
						replayToken: req.replayToken ?? replay.replayToken,
					}
				: req
			const envelope: DurableBatchEnvelope = {
				version: 1,
				requestId,
				operationKind: 'cache-push',
				scope: {
					endpoint: this.descriptor.storeId,
					storeId: this.descriptor.storeId,
					pov: this.povOf(part),
					schemaGeneration: this.descriptor.schemaGeneration,
					referenceCursor: meta.cursor,
					...(replay?.supported
						? { replayEpoch: replay.replayEpoch, replayToken: replay.replayToken }
						: {}),
				},
				payloadJson: JSON.stringify(wireReq),
				meta: {
					submitted: submitted.map((x) => ({
						id: x.id,
						generation: x.submittedGeneration ?? x.generation,
					})),
				},
				state: 'prepared',
				ownerGeneration: 0,
				attempts: 0,
				preparedAt: Date.now(),
				updatedAt: Date.now(),
			}
			// ATOMIC preparation: journal + submittedGeneration stamps commit
			// together BEFORE any dispatch. Storage failure prevents sending.
			await runSharedIdbTransaction(
				this.dbConfig,
				[CACHE_PENDING_STORE, CACHE_JOURNAL_STORE],
				async (tx) => {
					const pendStore = tx.objectStore(CACHE_PENDING_STORE)
					const ops: Promise<unknown>[] = []
					for (const x of submitted) ops.push(storePut(pendStore, clone(x)))
					ops.push(storePut(tx.objectStore(CACHE_JOURNAL_STORE), clone(envelope)))
					await Promise.all(ops)
				}
			)
			return this.dispatchJournaled(part, wireReq, envelope, !!replay?.supported)
		})
	}
	private async pushLegacy(
		part: string,
		req: import('@linq.ts/core/cache-sync').CacheSyncPushRequest,
		submitted: PendingRec[],
		meta: MetaRec,
		wire: CacheSyncChange[]
	): Promise<PushOutcome> {
		void wire
		let result: import('@linq.ts/core/cache-sync').CacheSyncPushResult
		try {
			result = await this.options.transport.push(req)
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
			if (this.candidate && meta.cursor) this.candidate.cursor = meta.cursor
			return { status: 'refused' as const, conflicts, mappings: [], affected: 0 }
		}
		await this.applyAcceptedPush(
			part,
			result,
			null,
			submitted.map((x) => ({ id: x.id, generation: x.submittedGeneration ?? x.generation }))
		)
		return {
			status: 'accepted' as const,
			conflicts: [],
			mappings: clone(result.mappings) as CacheSyncIdMapping[],
			affected: result.affected,
		}
	}
	private async finishRefusedJournal(part: string, envelope: DurableBatchEnvelope): Promise<void> {
		const result = JSON.parse(
			envelope.resultJson ?? '{}'
		) as import('@linq.ts/core/cache-sync').CacheSyncPushRefused
		const meta = await this.ensureMeta(part)
		const conflicts: CacheConflict[] = (result.conflicts ?? []).map((c) => ({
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
			[...(result.prePushChanges ?? [])],
			new Map(),
			conflicts
		)
		if (this.candidate && meta.cursor) this.candidate.cursor = meta.cursor
		await this.journalStorage().transition(
			envelope.requestId,
			{ state: envelope.state, ownerGeneration: envelope.ownerGeneration },
			{ state: 'completed' }
		)
	}
	private async dispatchJournaled(
		part: string,
		req: import('@linq.ts/core/cache-sync').CacheSyncPushRequest,
		envelope: DurableBatchEnvelope,
		replaySupported: boolean
	): Promise<PushOutcome> {
		const journal = this.journalStorage()
		let current = envelope
		if (current.state === 'prepared') {
			current = await journal.transition(
				current.requestId,
				{ state: 'prepared', ownerGeneration: current.ownerGeneration },
				{
					state: 'possibly-sent',
					attempts: current.attempts + 1,
					ownerGeneration: Math.max(this.ownerGeneration, current.ownerGeneration + 1),
				}
			)
		}
		let result: import('@linq.ts/core/cache-sync').CacheSyncPushResult
		try {
			result = await this.options.transport.push(req)
		} catch (e) {
			if (
				e instanceof CacheSyncResetError ||
				(e as { code?: string })?.code === 'CACHE_SYNC_RESET'
			) {
				// F8: reset/schema expiry preserves the journal AS
				// reconciliation-required (never blindly replayed after reset).
				// Transition BEFORE redownload (no swallow: a failure here must
				// surface, otherwise the record silently stays possibly-sent).
				await journal.transition(
					current.requestId,
					{ state: current.state, ownerGeneration: current.ownerGeneration },
					{
						state: 'reconciliation-required',
						reconciliationNote:
							'reset-required during push (cursor expired or schema changed); durable submission retained for explicit reconciliation.',
					}
				)
				await this.redownload(part).catch(() => undefined)
				return {
					status: 'reconciliation-required' as const,
					conflicts: this.candidateConflicts,
					mappings: [],
					affected: 0,
					requestId: current.requestId,
					reconciliationNote:
						'reset-required during push; durable submission retained for explicit reconciliation.',
				}
			}
			// Uncertain outcome: replay-safe endpoints may be retried verbatim;
			// otherwise the journal becomes reconciliation-required (no blind resend).
			if (!replaySupported) {
				await journal
					.transition(
						current.requestId,
						{ state: current.state, ownerGeneration: current.ownerGeneration },
						{
							state: 'reconciliation-required',
							reconciliationNote: `dispatch outcome uncertain (${(e as Error)?.message ?? String(e)}); endpoint offers no safe replay.`,
						}
					)
					.catch(() => undefined)
			}
			return {
				status: 'reconciliation-required' as const,
				conflicts: [],
				mappings: [],
				affected: 0,
				requestId: current.requestId,
				reconciliationNote: `dispatch outcome uncertain (${(e as Error)?.message ?? String(e)}).`,
			}
		}
		validateCacheSyncPushResult(result)
		// Persist the terminal result BEFORE local application.
		const ackEnv = await journal.transition(
			current.requestId,
			{ state: current.state, ownerGeneration: current.ownerGeneration },
			{ state: 'acknowledged-awaiting-application', resultJson: JSON.stringify(result) }
		)
		if (result.status === 'refused') {
			await this.finishRefusedJournal(part, ackEnv)
			const conflicts: CacheConflict[] = result.conflicts.map((c) => ({
				table: c.table,
				key: c.key,
				op: c.op,
				localRow: c.localRow ? clone(c.localRow) : null,
				remoteRow: c.remoteRow ? clone(c.remoteRow) : null,
				reason: c.reason,
			}))
			return {
				status: 'refused' as const,
				conflicts,
				mappings: [],
				affected: 0,
				requestId: current.requestId,
			}
		}
		await this.applyAcceptedPush(part, result, ackEnv)
		return {
			status: 'accepted' as const,
			conflicts: [],
			mappings: clone(result.mappings) as CacheSyncIdMapping[],
			affected: result.affected,
			requestId: current.requestId,
		}
	}
	private async applyAcceptedPush(
		part: string,
		result: import('@linq.ts/core/cache-sync').CacheSyncPushAccepted,
		envelope: DurableBatchEnvelope | null,
		submittedOverride?: { id: string; generation: number }[]
	): Promise<void> {
		// Accepted: apply mappings + canonical rows + pre-push changes, clear
		// only submitted generations. F6: pending/rows/meta are read INSIDE
		// the acknowledgement transaction and only submitted generations are
		// cleared/merged — a local edit landing mid-ack (newer generation or
		// new pending id) survives; meta generation/nextTemp only advance.
		const submittedList =
			submittedOverride ??
			(envelope?.meta as { submitted?: { id: string; generation: number }[] } | undefined)
				?.submitted ??
			[]
		const submittedGen = new Map(submittedList.map((x) => [x.id, x.generation]))
		const mappings = result.mappings ?? []
		const tempToServer = new Map<string, CacheSyncKey>()
		for (const m of mappings)
			tempToServer.set(`${m.table} ${cacheSyncKeyString(m.temporaryKey)}`, m.serverKey)
		const stores = envelope
			? [CACHE_ROWS_STORE, CACHE_PENDING_STORE, CACHE_META_STORE, CACHE_JOURNAL_STORE]
			: [CACHE_ROWS_STORE, CACHE_PENDING_STORE, CACHE_META_STORE]
		let rowsBefore: RowRec[] = []
		let rowsAfter: Map<string, RowRec> = new Map()
		await runSharedIdbTransaction(this.dbConfig, stores, async (tx) => {
			const rowStore = tx.objectStore(CACHE_ROWS_STORE)
			const pendStore = tx.objectStore(CACHE_PENDING_STORE)
			const metaStore = tx.objectStore(CACHE_META_STORE)
			const metaNow =
				((await storeGet(metaStore, part)) as MetaRec | undefined) ?? (await this.ensureMeta(part))
			const pendNow = ((await storeGetAll(pendStore)) as PendingRec[]).filter((x) =>
				String(x.id).startsWith(`${part}\u0000`)
			)
			const remaining = pendNow.filter((x) => !(submittedGen.get(x.id) === x.generation))
			const rowsNow = ((await storeGetAll(rowStore)) as RowRec[]).filter((r) =>
				String(r.id).startsWith(`${part}\u0000`)
			)
			const finalRows = new Map<string, RowRec>()
			for (const r of rowsNow) finalRows.set(r.id, clone(r))
			rowsBefore = rowsNow
			rowsAfter = finalRows
			for (const c of result.prePushChanges ?? []) {
				const id = recId(part, c.table, cacheSyncKeyString(c.key))
				const held = remaining.some(
					(x) => x.table === c.table && x.keyStr === cacheSyncKeyString(c.key)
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
			const remappedPending = remaining.map((x) => {
				if (x.row) {
					const r = remapCacheSyncKeys(clone(x.row), mappings, this.descriptor, x.table)
					const t = tableDescriptor(this.descriptor, x.table)
					const nk = keyOfRow(r, t)
					return {
						...x,
						row: r,
						key: nk,
						keyStr: cacheSyncKeyString(nk),
						id: recId(part, x.table, cacheSyncKeyString(nk)),
					}
				}
				const sk = tempToServer.get(`${x.table} ${x.keyStr}`)
				return sk
					? {
							...x,
							key: sk,
							keyStr: cacheSyncKeyString(sk),
							id: recId(part, x.table, cacheSyncKeyString(sk)),
						}
					: x
			})
			for (const x of remappedPending) {
				const t = tableDescriptor(this.descriptor, x.table)
				if (x.op === 'delete' || !x.row) {
					finalRows.delete(recId(part, x.table, x.keyStr))
					continue
				}
				const row = remapCacheSyncKeys(clone(x.row), [], this.descriptor, x.table)
				const k = cacheSyncKeyString(keyOfRow(row, t))
				finalRows.set(recId(part, x.table, k), {
					id: recId(part, x.table, k),
					table: x.table,
					key: keyOfRow(row, t),
					keyStr: k,
					row,
				})
			}
			const ops: Promise<unknown>[] = []
			const prevRows = (await storeGetAll(rowStore)) as RowRec[]
			for (const r of prevRows)
				if (String(r.id).startsWith(`${part}\u0000`)) ops.push(storeDelete(rowStore, r.id))
			for (const rec of finalRows.values()) ops.push(storePut(rowStore, clone(rec)))
			const prevPend = (await storeGetAll(pendStore)) as PendingRec[]
			// F6: clear ONLY submitted generations; newer/new pending records survive.
			for (const x of prevPend) {
				if (!String(x.id).startsWith(`${part}\u0000`)) continue
				if (submittedGen.get(x.id) === x.generation) ops.push(storeDelete(pendStore, x.id))
			}
			for (const x of remappedPending) ops.push(storePut(pendStore, clone(x)))
			// F6: cursor advances; generation/nextTemp NEVER regress below stored.
			const mergedMeta: MetaRec = {
				...metaNow,
				cursor: result.nextCursor,
				generation: Math.max(metaNow.generation, ...remaining.map((x) => x.generation), 0),
				nextTemp: Math.min(metaNow.nextTemp, -1),
			}
			ops.push(storePut(metaStore, clone(mergedMeta)))
			if (envelope) {
				// F7: conditional journal completion inside the SAME transaction —
				// a stale owner (generation taken over) aborts the whole ack.
				const jstore = tx.objectStore(CACHE_JOURNAL_STORE)
				const cur = (await storeGet(jstore, envelope.requestId)) as DurableBatchEnvelope | undefined
				if (!cur)
					throw new Error(`durable-batch '${envelope.requestId}' not found during acknowledgement.`)
				if (cur.state !== 'acknowledged-awaiting-application')
					throw new Error(
						`durable-batch '${envelope.requestId}' is '${cur.state}', expected 'acknowledged-awaiting-application' (stale owner?).`
					)
				if (cur.ownerGeneration !== envelope.ownerGeneration)
					throw new Error(
						`durable-batch '${envelope.requestId}' owner mismatch: expected generation ${envelope.ownerGeneration}, found ${cur.ownerGeneration} (stale owner?).`
					)
				ops.push(
					storePut(jstore, clone({ ...cur, state: 'completed' as const, updatedAt: Date.now() }))
				)
			}
			await Promise.all(ops)
		})
		this.candidate = null
		this.publishTables(part, await this.changedTables(rowsBefore, rowsAfter))
		this.coordination.publish?.({
			type: 'cache-sync-done',
			partition: part,
			pov: this.povOf(part),
			origin: this.origin,
		})
		// F10: reclaim completed journal records past retention (best-effort).
		if (envelope) {
			const retentionMs = this.options.durable?.retentionMs ?? 7 * 24 * 60 * 60 * 1000
			void this.journalStorage()
				.cleanup(Date.now() - retentionMs)
				.catch(() => undefined)
		}
	}
	async sync(part?: string): Promise<{ pull: PullOutcome; push: PushOutcome }> {
		const target = part ?? this.part()
		return this.trackSync(target, async () => {
			const p = await this.pull(target)
			if (p.status === 'conflicted')
				return {
					pull: p,
					push: { status: 'refused', conflicts: p.conflicts, mappings: [], affected: 0 },
				}
			if (p.status === 'reset-required' || p.status === 'reconciliation-required')
				return {
					pull: p,
					push: {
						status: 'reconciliation-required',
						conflicts: [],
						mappings: [],
						affected: 0,
						reconciliationNote: `sync aborted: pull reported ${p.status}; refusing to push against an unreconciled cursor.`,
					},
				}
			const push = await this.push(target)
			return { pull: p, push }
		})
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
interface WrapStep {
	readonly fn: WrapFn
	readonly deps: readonly ViewDependency[]
}
class CachedQueryable<Entry> {
	readonly owner: object
	constructor(
		private readonly cache: BrowserCachedStore,
		private readonly table: string,
		private readonly wraps: WrapStep[]
	) {
		this.owner = cache
	}
	get [VIEW_SOURCE](): ViewSourceMeta {
		return {
			dependencies: mergeViewDependencies(
				[cacheViewDependency(this.cache, this.table)],
				...this.wraps.map((step) => step.deps)
			),
		}
	}
	private async load(): Promise<any> {
		const rows = await this.cache.readTableRows<Entry>(this.table)
		let q: any = MemQueryable.from(
			{ [Symbol.iterator]: () => rowsGen(rows) } as Iterable<Entry>,
			this.cache
		)
		for (const step of this.wraps) q = step.fn(q)
		return q
	}
	private chain(fn: WrapFn, deps: readonly ViewDependency[] = []): any {
		return new CachedQueryable(this.cache, this.table, [...this.wraps, { fn, deps }])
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
		return this.chain((q: any) => q.zip(a, b, c), viewDependenciesOf(a))
	}
	concat(a: any): any {
		return this.chain((q: any) => q.concat(a), viewDependenciesOf(a))
	}
	union(a: any): any {
		return this.chain((q: any) => q.union(a), viewDependenciesOf(a))
	}
	unionBy(a: any, b: any): any {
		return this.chain((q: any) => q.unionBy(a, b), viewDependenciesOf(a))
	}
	intersect(a: any): any {
		return this.chain((q: any) => q.intersect(a), viewDependenciesOf(a))
	}
	intersectBy(a: any, b: any): any {
		return this.chain((q: any) => q.intersectBy(a, b), viewDependenciesOf(a))
	}
	except(a: any): any {
		return this.chain((q: any) => q.except(a), viewDependenciesOf(a))
	}
	exceptBy(a: any, b: any): any {
		return this.chain((q: any) => q.exceptBy(a, b), viewDependenciesOf(a))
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
		return this.chain((q: any) => q.groupJoin(a, b, c, d), viewDependenciesOf(a))
	}
	join(a: any, b: any, c: any, d?: any): any {
		return this.chain((q: any) => q.join(a, b, c, d), viewDependenciesOf(a))
	}
	selectMany(a: any): any {
		return this.chain(
			(q: any) => q.selectMany(a),
			[opaqueViewDependency(null, 'selectMany callback source')]
		)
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
		for (const step of this.wraps) q = step.fn(q)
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
