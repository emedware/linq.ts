// `@linq.ts/google-sheets/cache-server` — snapshot-based Sheets cache
// adapter server (add-sheets-cache-adapter).
//
// The deployment wires ONE handler (`createSheetsCacheRpcHandler`) behind
// the coordinator endpoint — or drives `SheetsCacheServer` directly over
// an injected authenticated Sheets transport + script lock in
// Node/serverless hosts. Either way the whole operation (full scan,
// conflict validation, mutation planning, one native
// `spreadsheets.batchUpdate`, result capture) runs inside ONE critical
// section under the SAME script lock the sheets-write-coordinator uses:
// participating applications (coordinated CRUD, cache push) share a
// single authority and serialize; human edits outside the endpoint are
// observed by the next full scan, never excluded.
//
// Durable state lives in reserved companion sheets provisioned by
// `setupSheetsCache`:
//   linq.ts-cache-meta       store header (marker, generations, counters)
//   linq.ts-cache-observed   key-indexed last observed rows
//   linq.ts-cache-tombstones deletion history (identity -> boundary)
//   linq.ts-cache-receipts   creationRequestId receipts
//   linq.ts-cache-batches    whole-batch terminal receipts (replay)
//   linq.ts-cache-snapshots  retained immutable pagination snapshots
//
// Every pull/push first scans all configured native tables and publishes
// the new observed state atomically (one native batch) with a monotonic
// observation boundary; cursors bind store/schema/auth/retention and an
// optional snapshot token. Accepted pushes commit business writes,
// observed-state updates, key-allocation counters, and receipts in ONE
// native batch. After commit the planner re-reads actual values
// (including formula outcomes) under the same lock; a capture failure
// after commit surfaces as indeterminate (receipts prevent duplicates).
//
// Limits: batches that cannot fit the coordinator caps (500 native
// requests / 50,000 cells, counting appendCells) reject before mutation
// with a resource-limit outcome — nothing is split or partially applied.

import type {
	CacheSyncChange,
	CacheSyncConflict,
	CacheSyncCursorPayload,
	CacheSyncIdMapping,
	CacheSyncKey,
	CacheSyncPullRequest,
	CacheSyncPullResult,
	CacheSyncPushAccepted,
	CacheSyncPushRequest,
	CacheSyncPushResult,
	CacheSyncRemoteChange,
	CacheSyncRetentionPolicy,
	CacheSyncStoreDescriptor,
	CacheSyncTransport,
} from '@linq.ts/core/cache-sync'
import {
	CacheSyncProtocolError,
	CacheSyncResetError,
	cacheSyncFieldsEqual,
	cacheSyncKeyString,
	cacheSyncKeyToArray,
	cacheSyncPushFingerprint,
	cacheSyncReplayToken,
	decodeCacheSyncCursor,
	encodeCacheSyncCursor,
	keyOfRow,
	orderCacheSyncChanges,
	remapCacheSyncKeys,
	tableDescriptor,
	validateCacheSyncDescriptor,
	validateCacheSyncPushRequest,
} from '@linq.ts/core/cache-sync'
import type { SheetsCacheRpcRequest, SheetsCacheRpcResponse } from './cache'
import { SHEETS_COORD_MAX_BATCH_CELLS, SHEETS_COORD_MAX_BATCH_REQUESTS } from './coordination'
import type {
	CoordNativeRequest,
	CoordScriptLock,
	CoordSyncBatchTransport,
	CoordSyncSheetsTransport,
} from './coordination-engine'
import { createDiscoveryCache, type DiscoveryCache, fetchDiscovery } from './discovery'
import { SheetsError } from './errors'
import { keyString, validateKeys, validateRowKeys } from './keys'
import {
	chargeSheetsCall,
	createSheetsCallBudget,
	releaseSheetsCallBudget,
	type SheetsCallBudget,
	tryReserveSheetsAdmission,
	withSheetsCallAdmission,
} from './scheduling'
import { fetchTableRowsWithGrid } from './source'
import type { SheetsCell, SheetsTableMeta, SheetsTransport } from './types'
import { SHEETS_ROW_METADATA_KEY } from './types'

/** Companion sheet titles (reserved; validated by ownership marker). */
export const SHEETS_CACHE_META_SHEET = 'linq.ts-cache-meta'
export const SHEETS_CACHE_OBSERVED_SHEET = 'linq.ts-cache-observed'
export const SHEETS_CACHE_TOMBSTONES_SHEET = 'linq.ts-cache-tombstones'
export const SHEETS_CACHE_RECEIPTS_SHEET = 'linq.ts-cache-receipts'
export const SHEETS_CACHE_BATCHES_SHEET = 'linq.ts-cache-batches'
export const SHEETS_CACHE_SNAPSHOTS_SHEET = 'linq.ts-cache-snapshots'
export const SHEETS_CACHE_COMPANION_SHEETS = [
	SHEETS_CACHE_META_SHEET,
	SHEETS_CACHE_OBSERVED_SHEET,
	SHEETS_CACHE_TOMBSTONES_SHEET,
	SHEETS_CACHE_RECEIPTS_SHEET,
	SHEETS_CACHE_BATCHES_SHEET,
	SHEETS_CACHE_SNAPSHOTS_SHEET,
] as const
/** Ownership marker stored in the meta sheet (distinguishes our state from a same-named human sheet). */
export const SHEETS_CACHE_MARKER = 'linq.ts-cache/v1'
/** Row-identity metadata attached to synced rows (managed by prepareTable). */
export const SHEETS_CACHE_ROW_METADATA_KEY = SHEETS_ROW_METADATA_KEY
/** Default retention: tombstones/snapshots/receipts older than this are reclaimable. */
export const SHEETS_CACHE_DEFAULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
/** Default immutable-snapshot lifetime for pagination. */
export const SHEETS_CACHE_DEFAULT_SNAPSHOT_TTL_MS = 60 * 60 * 1000

const META_COLUMNS = ['key', 'value'] as const
const OBSERVED_COLUMNS = [
	'tableName',
	'tableId',
	'keyJson',
	'rowJson',
	'fingerprint',
	'boundary',
	'rowIndex',
] as const
const TOMBSTONE_COLUMNS = ['tableName', 'keyJson', 'boundary', 'deletedAt'] as const
const RECEIPT_COLUMNS = [
	'namespace',
	'tableName',
	'creationRequestId',
	'serverKeyJson',
	'fingerprint',
	'createdAt',
	'expiresAt',
	'deleted',
] as const
const BATCH_COLUMNS = [
	'namespace',
	'storeId',
	'batchRequestId',
	'schemaGeneration',
	'fingerprint',
	'replayEpoch',
	'resultJson',
	'createdAt',
	'expiresAt',
] as const
const SNAPSHOT_COLUMNS = ['token', 'boundary', 'createdAt', 'expiresAt', 'payloadJson'] as const

export interface SheetsCacheServerOptions {
	/** Authenticated namespace for creation receipts (host supplies per request principal). */
	namespace?: string
	/** Authorization generation bound into cursors (visibility/POV). Default 'default'. */
	authGeneration?: string
	/** Bounded lock wait (ms). Default 30000. */
	lockTimeoutMs?: number
	retention?: {
		retainOps?: number
		retainCreationReceiptsMs?: number
		retainReplayEpochs?: number
		snapshotTtlMs?: number
		/** Tombstone retention (ms since deletion). Default: creation-receipt retention. */
		retainTombstonesMs?: number
	}
	now?: () => number
	limits?: { maxBatchRequests?: number; maxBatchCells?: number }
	authorize?: (
		op: 'describe' | 'pull' | 'push' | 'maintain' | 'setup',
		storeId: string
	) => boolean | Promise<boolean>
	discoveryCache?: DiscoveryCache
	dateCodec?: import('./types').SheetsDateCodec | null
	/** Optional shared quota admission: pull scans + push preflight/commit
	 * charge their actual Google requests; insufficient budget defers the
	 * RPC (definite pre-mutation) without advancing cursor/journal. */
	admission?: import('./scheduling').SheetsAdmissionStore
	admissionCost?: number
	admissionPrincipalKey?: string
	admissionProjectKey?: string
}

/** Input-only maintenance retention overrides (outputs live on the result). */
export interface SheetsCacheMaintainOptions {
	retainOps?: number
	retainReplayEpochs?: number
	retainCreationReceiptsMs?: number
	retainTombstonesMs?: number
}

export interface SheetsCacheSetupResult {
	descriptor: CacheSyncStoreDescriptor
	authGeneration: string
	retention: CacheSyncRetentionPolicy
	replayEpoch: number
	observed: number
}

/** Native batch seam (same shape the coordinator commits through). */
export interface SheetsCacheBatchTransport {
	batchUpdate(spreadsheetId: string, requests: CoordNativeRequest[]): Promise<unknown>
	readGridValuesBySheetId?(
		spreadsheetId: string,
		sheetId: number,
		startRowIndex: number,
		endRowIndex: number,
		startColumnIndex: number,
		endColumnIndex: number
	): Promise<{ values: SheetsCell[][] }>
	batchUpdateSync?(spreadsheetId: string, requests: CoordNativeRequest[]): unknown
	readGridValuesBySheetIdSync?(
		spreadsheetId: string,
		sheetId: number,
		startRowIndex: number,
		endRowIndex: number,
		startColumnIndex: number,
		endColumnIndex: number
	): { values: SheetsCell[][] }
}

/** Synchronous sheet-title resolver (host supplies SpreadsheetApp access). */

interface ObservedEntry {
	table: string
	tableId: string
	keyJson: string
	row: Record<string, unknown>
	fingerprint: string
	boundary: number
	rowIndex: number
}

interface Tombstone {
	table: string
	keyJson: string
	boundary: number
	deletedAt: number
}

interface CreationReceipt {
	namespace: string
	table: string
	creationRequestId: string
	serverKey: CacheSyncKey
	serverKeyJson: string
	fingerprint: string
	createdAt: number
	expiresAt: number
	deleted: boolean
}

interface BatchReceipt {
	namespace: string
	storeId: string
	batchRequestId: string
	schemaGeneration: string
	fingerprint: string
	replayEpoch: number
	resultJson: string
	createdAt: number
	expiresAt: number
}

interface SnapshotRecord {
	token: string
	boundary: number
	createdAt: number
	expiresAt: number
	payload: {
		rows: readonly { table: string; row: Record<string, unknown> }[]
		deletedKeys: readonly { table: string; key: CacheSyncKey }[]
		changes: readonly CacheSyncRemoteChange[]
	}
}

interface CacheMeta {
	marker: string
	storeId: string
	schemaGeneration: string
	boundary: number
	retentionEpoch: number
	oldestBoundary: number
	replayEpoch: number
	minReplayEpoch: number
	installedAt: number
}

function fingerprintRow(row: Record<string, unknown>, fields?: readonly string[]): string {
	const keys = fields?.length ? [...fields].sort() : Object.keys(row).sort()
	const o: Record<string, unknown> = {}
	for (const k of keys) o[k] = row[k]
	return JSON.stringify(o)
}

function stableConflictOrder(a: CacheSyncConflict, b: CacheSyncConflict): number {
	return `${a.table} ${cacheSyncKeyString(a.key)}`.localeCompare(
		`${b.table} ${cacheSyncKeyString(b.key)}`
	)
}

function reqCells(req: CoordNativeRequest): number {
	const rec = req as {
		updateCells?: { rows?: { values?: unknown[] }[] }
		appendCells?: { rows?: { values?: unknown[] }[] }
	}
	const rows = rec.updateCells?.rows ?? rec.appendCells?.rows
	if (!rows) return 0
	return rows.reduce((n, r) => n + (r.values?.length ?? 0), 0)
}

function toUserEntered(v: unknown): Record<string, unknown> {
	if (v === null || v === undefined) return {}
	if (typeof v === 'number') return { userEnteredValue: { numberValue: v } }
	if (typeof v === 'boolean') return { userEnteredValue: { boolValue: v } }
	return { userEnteredValue: { stringValue: String(v) } }
}

function gridRangeRequest(
	sheetId: number,
	startRowIndex: number,
	endRowIndex: number,
	startColumnIndex: number,
	endColumnIndex: number,
	values: unknown[][]
): CoordNativeRequest {
	return {
		updateCells: {
			range: { sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex },
			rows: values.map((row) => ({ values: row.map((v) => toUserEntered(v)) })),
			fields: 'userEnteredValue',
		},
	}
}

type CellRow = unknown[]

function cellStr(v: unknown): string {
	return v === null || v === undefined ? '' : String(v)
}

function busyError(): Error {
	return Object.assign(
		new Error(
			'Sheets cache script lock busy; no mutation was made. Retry after the current coordinator operation completes.'
		),
		{ code: 'CACHE_SYNC_BUSY', retryable: true }
	)
}

export class SheetsCacheServer implements CacheSyncTransport {
	private readonly cache: DiscoveryCache
	private sheetIdCache = new Map<string, number>()
	constructor(
		private readonly opts: {
			spreadsheetId: string
			transport: SheetsTransport
			batch: SheetsCacheBatchTransport
			lock: CoordScriptLock
			descriptor: CacheSyncStoreDescriptor
			options?: SheetsCacheServerOptions
			sheetIdResolver?: SheetsCacheSheetResolver
			companionSheetIds?: Readonly<Record<string, number>>
			syncTransport?: CoordSyncSheetsTransport
			syncBatch?: CoordSyncBatchTransport
		}
	) {
		validateCacheSyncDescriptor(opts.descriptor)
		// Composite foreign keys are declared-but-unenforceable in this
		// adapter (single-column reference validation only): reject the
		// descriptor explicitly instead of silently ignoring the constraint.
		for (const t of opts.descriptor.tables)
			for (const fk of t.foreignKeys ?? [])
				if (fk.columns.length !== 1 || fk.referencesColumns.length !== 1)
					throw new Error(
						`cache-sync table '${t.table}' declares a composite foreign key (${fk.columns.join(', ')} -> ${fk.referencesTable}.${fk.referencesColumns.join(', ')}); composite FKs are not enforced by the Sheets cache adapter — declare single-column references.`
					)
		this.cache = opts.options?.discoveryCache ?? createDiscoveryCache()
	}

	private now(): number {
		return this.opts.options?.now ? this.opts.options.now() : Date.now()
	}
	private ns(): string {
		return this.opts.options?.namespace ?? 'default'
	}
	private authGeneration(): string {
		return this.opts.options?.authGeneration ?? 'default'
	}
	private lockTimeout(): number {
		return this.opts.options?.lockTimeoutMs ?? 30_000
	}
	/**
	 * Operation-local call budget (3.1): the budget object travels through
	 * the operation context explicitly — NO instance fields — so
	 * overlapping invocations (lock contention) can never clobber each
	 * other's accounting. Every actual Google call charges its KIND's
	 * independent reservation; unused capacity releases on exit.
	 */
	private opBudget: SheetsCallBudget | null = null
	private cacheBatch(): SheetsCacheBatchTransport {
		const base = this.opts.batch
		const budget = this.opBudget
		if (!budget || !this.opts.options?.admission) return base
		const charge = (kind: 'read' | 'write') => this.chargeBudget(budget, kind)
		const wrapped = Object.create(base) as SheetsCacheBatchTransport
		wrapped.batchUpdate = async (sid: string, reqs: CoordNativeRequest[]) => {
			charge('write')
			return base.batchUpdate(sid, reqs)
		}
		if (typeof base.readGridValuesBySheetId === 'function') {
			const orig = base.readGridValuesBySheetId
			wrapped.readGridValuesBySheetId = async (...args) => {
				charge('read')
				return orig.apply(base, args)
			}
		}
		if (typeof base.batchUpdateSync === 'function') {
			const orig = base.batchUpdateSync
			wrapped.batchUpdateSync = (sid: string, reqs: CoordNativeRequest[]) => {
				charge('write')
				return orig.call(base, sid, reqs)
			}
		}
		if (typeof base.readGridValuesBySheetIdSync === 'function') {
			const orig = base.readGridValuesBySheetIdSync
			wrapped.readGridValuesBySheetIdSync = (...args) => {
				charge('read')
				return orig.apply(base, args)
			}
		}
		return wrapped
	}
	private cacheTransport(): SheetsTransport {
		const base = this.opts.transport
		const budget = this.opBudget
		if (!budget || !this.opts.options?.admission) return base
		return withSheetsCallAdmission(base, (kind) => this.chargeBudget(budget, kind))
	}
	private chargeBudget(budget: SheetsCallBudget, kind: 'read' | 'write'): void {
		const store = this.opts.options?.admission
		if (!store) return
		chargeSheetsCall(store, budget, this.now(), undefined, kind)
	}
	/** Pre-lock admission for one RPC (serialized by the ledger lock when
	 * the store provides one). Reserves BOTH kinds independently (3.1): a
	 * push needs read capacity for its scan and write capacity for its
	 * commit; a pull needs reads only. Throws definite-uncommitted QUOTA
	 * with the bounded delay when either is unavailable — callers (RPC
	 * handler / direct transport) surface it as a deferral without
	 * advancing any cursor or journal state. Returns the operation-local
	 * budget (null when admission is not configured). */
	async admitCacheOperation(
		kind: 'read' | 'write',
		cost?: number
	): Promise<SheetsCallBudget | null> {
		const store = this.opts.options?.admission
		if (!store) return null
		const c = cost ?? this.opts.options?.admissionCost ?? 8
		const kinds: ('read' | 'write')[] = kind === 'read' ? ['read'] : ['read', 'write']
		const reservedByKind: Record<'read' | 'write', number> = { read: 0, write: 0 }
		const reservationIds: Partial<Record<'read' | 'write', string>> = {}
		const withLock = (store as { withLedgerLock?: unknown }).withLedgerLock as
			| (<T>(fn: () => T) => T)
			| undefined
		for (const k of kinds) {
			const doReserve = () =>
				tryReserveSheetsAdmission(store, {
					kind: k,
					projectKey: this.opts.options?.admissionProjectKey,
					principalKey: this.opts.options?.admissionPrincipalKey,
					cost: c,
					now: this.now(),
				})
			let r: ReturnType<typeof doReserve>
			try {
				r = withLock ? (withLock.call(store, doReserve) as typeof r) : doReserve()
			} catch (e) {
				this.rollbackReservation(store, reservedByKind, reservationIds)
				if (e instanceof SheetsError && e.code === 'QUOTA') throw e
				throw e
			}
			if (!r.ok) {
				this.rollbackReservation(store, reservedByKind, reservationIds)
				throw new SheetsError(
					'QUOTA',
					`Sheets cache quota deferred before mutation (${k} capacity unavailable); retry after the supplied delay.`,
					{ spreadsheetId: this.opts.spreadsheetId, operation: 'cache-admission' },
					'safe-retry',
					{ retryAfterMs: r.retryAfterMs, definiteUncommitted: true }
				)
			}
			reservedByKind[k] = c
			reservationIds[k] = r.reservationId
		}
		return createSheetsCallBudget({
			kind,
			reserved: c * kinds.length,
			reservedByKind,
			reservationIds,
			projectKey: this.opts.options?.admissionProjectKey,
			principalKey: this.opts.options?.admissionPrincipalKey,
		})
	}
	private rollbackReservation(
		store: import('./scheduling').SheetsAdmissionStore,
		reservedByKind: Record<'read' | 'write', number>,
		reservationIds: Partial<Record<'read' | 'write', string>>
	): void {
		for (const k of ['read', 'write'] as const) {
			if (reservationIds[k])
				store.release({
					reservationId: reservationIds[k],
					kind: k,
					projectKey: this.opts.options?.admissionProjectKey ?? 'default',
					principalKey: this.opts.options?.admissionPrincipalKey ?? 'default',
					cost: reservedByKind[k],
					now: this.now(),
				})
		}
	}
	/** Release an operation's unused capacity and clear the active context. */
	private clearAdmission(budget?: SheetsCallBudget | null): void {
		const b = budget ?? this.opBudget
		if (b) {
			try {
				releaseSheetsCallBudget(this.opts.options?.admission ?? null, b, this.now())
			} catch {
				/* capacity expires with the window */
			}
		}
		if (this.opBudget === b) this.opBudget = null
	}
	private maxRequests(): number {
		return this.opts.options?.limits?.maxBatchRequests ?? SHEETS_COORD_MAX_BATCH_REQUESTS
	}
	private maxCells(): number {
		return this.opts.options?.limits?.maxBatchCells ?? SHEETS_COORD_MAX_BATCH_CELLS
	}
	private snapshotTtlMs(): number {
		return this.opts.options?.retention?.snapshotTtlMs ?? SHEETS_CACHE_DEFAULT_SNAPSHOT_TTL_MS
	}

	private async authorize(op: 'describe' | 'pull' | 'push' | 'maintain' | 'setup'): Promise<void> {
		const fn = this.opts.options?.authorize
		if (fn && !(await fn(op, this.opts.descriptor.storeId)))
			throw new Error(`cache-sync ${op} rejected by host authorization.`)
	}

	private assertBatchLimits(requests: CoordNativeRequest[], what: string): void {
		if (requests.length > this.maxRequests())
			throw new SheetsError(
				'RESOURCE_LIMIT',
				`Planned Sheets cache batch of ${requests.length} requests exceeds the ${this.maxRequests()} limit (${what}); refusing before mutation.`,
				{ spreadsheetId: this.opts.spreadsheetId, operation: what }
			)
		let cells = 0
		for (const r of requests) cells += reqCells(r)
		if (cells > this.maxCells())
			throw new SheetsError(
				'RESOURCE_LIMIT',
				`Planned Sheets cache batch of ${cells} cells exceeds the ${this.maxCells()} cell limit (${what}); refusing before mutation.`,
				{ spreadsheetId: this.opts.spreadsheetId, operation: what }
			)
	}

	private pendingAdmissionKind: 'read' | 'write' | null = null
	private async withLock<T>(fn: () => Promise<T>): Promise<T> {
		// Admission BEFORE the business lock (task 4.2/4.4): kind is set by
		// the public operation wrappers below. The budget object is created
		// per invocation and bound as the active charging context only
		// WHILE this invocation holds the business lock (3.1) — a
		// contending invocation never charges against, releases, or
		// overwrites the holder's reservation; on busy it releases its own
		// unused capacity and defers.
		let budget: SheetsCallBudget | null = null
		try {
			if (this.opts.options?.admission && this.pendingAdmissionKind) {
				budget = await this.admitCacheOperation(this.pendingAdmissionKind)
			}
			return await this.withLockInner(fn, budget)
		} finally {
			this.clearAdmission(budget)
			this.pendingAdmissionKind = null
		}
	}
	private async withLockInner<T>(
		fn: () => Promise<T>,
		budget: SheetsCallBudget | null
	): Promise<T> {
		const lock = this.opts.lock
		let acquired = false
		try {
			acquired = lock.tryLock(this.lockTimeout())
		} catch {
			acquired = false
		}
		if (!acquired) throw busyError()
		const previous = this.opBudget
		this.opBudget = budget
		try {
			return await fn()
		} finally {
			this.opBudget = previous
			try {
				lock.releaseLock()
			} catch {
				/* best-effort at the seam */
			}
		}
	}

	private async sheetId(title: string): Promise<number> {
		const cached = this.sheetIdCache.get(title)
		if (cached !== undefined) return cached
		const known = this.opts.companionSheetIds?.[title]
		if (known !== undefined) {
			this.sheetIdCache.set(title, known)
			return known
		}
		if (!this.opts.sheetIdResolver)
			throw new Error(
				`Sheets cache companion sheet '${title}' has no resolver; pass sheetIdResolver or companionSheetIds (run setupSheetsCache first).`
			)
		const id = this.opts.sheetIdResolver(this.opts.spreadsheetId, title)
		this.sheetIdCache.set(title, id)
		return id
	}

	private async readCompanion(title: string, cols: number): Promise<CellRow[]> {
		const sheetId = await this.sheetId(title)
		if (typeof this.opts.batch.readGridValuesBySheetId !== 'function')
			throw new Error(
				'SheetsCacheServer requires batch.readGridValuesBySheetId (companion reads); refusing to guess.'
			)
		const grid = await this.cacheBatch().readGridValuesBySheetId!(
			this.opts.spreadsheetId,
			sheetId,
			0,
			100_000,
			0,
			cols
		)
		const rows = grid.values.slice(1).map((r) => r.map((c) => c.effectiveValue ?? c.formattedValue))
		// Trim trailing blank rows (the read window pads beyond the data).
		while (
			rows.length > 0 &&
			rows[rows.length - 1].every((v) => v === null || v === undefined || v === '')
		)
			rows.pop()
		return rows
	}

	private metaCells(meta: CacheMeta): CellRow[] {
		return [
			['marker', meta.marker],
			['storeId', meta.storeId],
			['schemaGeneration', meta.schemaGeneration],
			['boundary', String(meta.boundary)],
			['retentionEpoch', String(meta.retentionEpoch)],
			['oldestBoundary', String(meta.oldestBoundary)],
			['replayEpoch', String(meta.replayEpoch)],
			['minReplayEpoch', String(meta.minReplayEpoch)],
			['installedAt', String(meta.installedAt)],
		]
	}

	private async loadMeta(): Promise<CacheMeta> {
		const rows = await this.readCompanion(SHEETS_CACHE_META_SHEET, META_COLUMNS.length)
		const kv = new Map<string, string>()
		for (const r of rows) if (cellStr(r[0])) kv.set(cellStr(r[0]), cellStr(r[1]))
		if (kv.get('marker') !== SHEETS_CACHE_MARKER)
			throw new Error(
				`cache-sync store '${this.opts.descriptor.storeId}' is not installed or its companion state is damaged (missing ownership marker in '${SHEETS_CACHE_META_SHEET}'); run setupSheetsCache first.`
			)
		if (kv.get('storeId') !== this.opts.descriptor.storeId)
			throw new Error(
				`cache-sync companion state belongs to store '${kv.get('storeId')}', not '${this.opts.descriptor.storeId}'.`
			)
		const num = (k: string) => Number(kv.get(k) ?? 0)
		return {
			marker: SHEETS_CACHE_MARKER,
			storeId: this.opts.descriptor.storeId,
			schemaGeneration: kv.get('schemaGeneration') ?? '',
			boundary: num('boundary'),
			retentionEpoch: num('retentionEpoch'),
			oldestBoundary: num('oldestBoundary'),
			replayEpoch: kv.has('minReplayEpoch') ? num('replayEpoch') : num('replayEpoch') + 1,
			minReplayEpoch: kv.has('minReplayEpoch') ? num('minReplayEpoch') : num('replayEpoch') + 1,
			installedAt: num('installedAt'),
		}
	}

	private async loadObserved(): Promise<Map<string, ObservedEntry>> {
		const rows = await this.readCompanion(SHEETS_CACHE_OBSERVED_SHEET, OBSERVED_COLUMNS.length)
		const out = new Map<string, ObservedEntry>()
		for (const r of rows) {
			const table = cellStr(r[0])
			if (!table) continue
			const keyJsonStr = cellStr(r[2])
			let row: Record<string, unknown>
			try {
				row = JSON.parse(cellStr(r[3]) || '{}')
			} catch {
				throw new Error(
					`cache-sync observed state is damaged (unparseable row for table '${table}' key ${keyJsonStr}); a full reset (setupSheetsCache) is required.`
				)
			}
			out.set(`${table}\u0000${keyJsonStr}`, {
				table,
				tableId: cellStr(r[1]),
				keyJson: keyJsonStr,
				row,
				fingerprint: cellStr(r[4]),
				boundary: Number(cellStr(r[5]) || 0),
				rowIndex: Number(cellStr(r[6]) || 0),
			})
		}
		return out
	}

	private async loadTombstones(): Promise<Map<string, Tombstone>> {
		const rows = await this.readCompanion(SHEETS_CACHE_TOMBSTONES_SHEET, TOMBSTONE_COLUMNS.length)
		const out = new Map<string, Tombstone>()
		for (const r of rows) {
			const table = cellStr(r[0])
			if (!table) continue
			out.set(`${table}\u0000${cellStr(r[1])}`, {
				table,
				keyJson: cellStr(r[1]),
				boundary: Number(cellStr(r[2]) || 0),
				deletedAt: Number(cellStr(r[3]) || 0),
			})
		}
		return out
	}

	private async loadReceipts(): Promise<CreationReceipt[]> {
		const rows = await this.readCompanion(SHEETS_CACHE_RECEIPTS_SHEET, RECEIPT_COLUMNS.length)
		const out: CreationReceipt[] = []
		for (const r of rows) {
			if (!cellStr(r[2])) continue
			out.push({
				namespace: cellStr(r[0]),
				table: cellStr(r[1]),
				creationRequestId: cellStr(r[2]),
				serverKeyJson: cellStr(r[3]),
				serverKey: JSON.parse(cellStr(r[3]) || 'null'),
				fingerprint: cellStr(r[4]),
				createdAt: Number(cellStr(r[5]) || 0),
				expiresAt: Number(cellStr(r[6]) || 0),
				deleted: cellStr(r[7]) === '1',
			})
		}
		return out
	}

	private async loadBatches(): Promise<BatchReceipt[]> {
		const rows = await this.readCompanion(SHEETS_CACHE_BATCHES_SHEET, BATCH_COLUMNS.length)
		const out: BatchReceipt[] = []
		for (const r of rows) {
			if (!cellStr(r[2])) continue
			out.push({
				namespace: cellStr(r[0]),
				storeId: cellStr(r[1]),
				batchRequestId: cellStr(r[2]),
				schemaGeneration: cellStr(r[3]),
				fingerprint: cellStr(r[4]),
				replayEpoch: Number(cellStr(r[5]) || 0),
				resultJson: cellStr(r[6]),
				createdAt: Number(cellStr(r[7]) || 0),
				expiresAt: Number(cellStr(r[8]) || 0),
			})
		}
		return out
	}

	private async loadSnapshots(): Promise<SnapshotRecord[]> {
		const rows = await this.readCompanion(SHEETS_CACHE_SNAPSHOTS_SHEET, SNAPSHOT_COLUMNS.length)
		const out: SnapshotRecord[] = []
		for (const r of rows) {
			if (!cellStr(r[0])) continue
			let payload: SnapshotRecord['payload']
			try {
				payload = JSON.parse(cellStr(r[4]) || '{}')
			} catch {
				throw new Error(
					`cache-sync snapshot state is damaged (unparseable payload for token '${cellStr(r[0])}'); expired snapshots are reclaimed by maintenance.`
				)
			}
			out.push({
				token: cellStr(r[0]),
				boundary: Number(cellStr(r[1]) || 0),
				createdAt: Number(cellStr(r[2]) || 0),
				expiresAt: Number(cellStr(r[3]) || 0),
				payload,
			})
		}
		return out
	}

	private async discover(): Promise<Map<string, SheetsTableMeta>> {
		return fetchDiscovery({
			spreadsheetId: this.opts.spreadsheetId,
			transport: this.cacheTransport(),
			cache: this.cache,
		})
	}

	private async scanAll(): Promise<{
		tables: Map<string, SheetsTableMeta>
		rowsByTable: Map<string, { row: Record<string, unknown>; rowIndex: number }[]>
		formulasByTable: Map<string, Set<string>>
	}> {
		const tables = await this.discover()
		const rowsByTable = new Map<string, { row: Record<string, unknown>; rowIndex: number }[]>()
		const formulasByTable = new Map<string, Set<string>>()
		for (const t of this.opts.descriptor.tables) {
			const meta = tables.get(t.table)
			if (!meta)
				throw new SheetsError(
					'TABLE_NOT_FOUND',
					`Native table '${t.table}' not found in spreadsheet '${this.opts.spreadsheetId}'; the cache store schema has drifted and requires reset/re-setup.`,
					{ spreadsheetId: this.opts.spreadsheetId, table: t.table, operation: 'cache-scan' }
				)
			for (const col of t.keyColumns)
				if (!meta.columns.some((c) => c.columnName === col))
					throw new CacheSyncResetError(
						`cache-sync schema drift: table '${t.table}' no longer has key column '${col}'; full re-download required.`
					)
			const { rows, grid } = await fetchTableRowsWithGrid(
				{
					spreadsheetId: this.opts.spreadsheetId,
					transport: this.opts.transport,
					cache: this.cache,
					owner: this,
					dateCodec: this.opts.options?.dateCodec ?? null,
				},
				meta
			)
			const located: { row: Record<string, unknown>; rowIndex: number }[] = []
			const formulas = new Set<string>()
			let ri = 0
			for (let r = 0; r < grid.values.length; r++) {
				const full = grid.values[r]
				const start = meta.gridRange.startColumnIndex
				const cells =
					start > 0 && full.length > meta.columns.length
						? full.slice(start, start + meta.columns.length)
						: full
				cells.forEach((c, i) => {
					if (c.formula && meta.columns[i]) formulas.add(meta.columns[i].columnName)
				})
				const blank = cells.every(
					(c) =>
						(c.effectiveValue === null ||
							c.effectiveValue === undefined ||
							c.effectiveValue === '') &&
						!c.formula &&
						!c.error
				)
				if (blank) continue
				const decoded = rows[ri++]
				if (!decoded) continue
				located.push({ row: decoded, rowIndex: meta.gridRange.startRowIndex + r + 1 })
			}
			rowsByTable.set(t.table, located)
			formulasByTable.set(t.table, formulas)
		}
		return { tables, rowsByTable, formulasByTable }
	}

	private observedFromScan(
		scan: Awaited<ReturnType<SheetsCacheServer['scanAll']>>,
		boundary: number
	): Map<string, ObservedEntry> {
		const out = new Map<string, ObservedEntry>()
		for (const t of this.opts.descriptor.tables) {
			const meta = scan.tables.get(t.table)!
			for (const { row, rowIndex } of scan.rowsByTable.get(t.table) ?? []) {
				validateRowKeys(row, [...t.keyColumns], { table: t.table })
				const keyJson = JSON.stringify(cacheSyncKeyToArray(keyOfRow(row, t)))
				out.set(`${t.table}\u0000${keyJson}`, {
					table: t.table,
					tableId: meta.tableId,
					keyJson,
					row: { ...row },
					fingerprint: fingerprintRow(row),
					boundary,
					rowIndex,
				})
			}
		}
		return out
	}

	/** Rewrite-based companion publication requests (observed + tombstones + meta). */
	private async planCompanionRequests(args: {
		prevObserved: Map<string, ObservedEntry>
		prevTombstones: Map<string, Tombstone>
		prevObservedRowCount: number
		prevTombstoneRowCount: number
		nextObserved: Map<string, ObservedEntry>
		nextTombstones: Map<string, Tombstone>
		meta: CacheMeta
		newBoundary: number
		extraReceipts?: CreationReceipt[]
		prevReceipts?: CreationReceipt[]
		/** True when a pre-existing receipt's deleted flag changed in this batch. */
		receiptsDirty?: boolean
	}): Promise<CoordNativeRequest[]> {
		const requests: CoordNativeRequest[] = []
		const observedSheetId = await this.sheetId(SHEETS_CACHE_OBSERVED_SHEET)
		const tombSheetId = await this.sheetId(SHEETS_CACHE_TOMBSTONES_SHEET)
		const metaSheetId = await this.sheetId(SHEETS_CACHE_META_SHEET)
		const obsLines: CellRow[] = [...args.nextObserved.values()].map((e) => [
			e.table,
			e.tableId,
			e.keyJson,
			JSON.stringify(e.row),
			e.fingerprint,
			String(e.boundary),
			String(e.rowIndex),
		])
		while (obsLines.length < args.prevObservedRowCount) obsLines.push(['', '', '', '', '', '', ''])
		if (obsLines.length > 0)
			requests.push(
				gridRangeRequest(
					observedSheetId,
					1,
					1 + obsLines.length,
					0,
					OBSERVED_COLUMNS.length,
					obsLines
				)
			)
		const tombLines: CellRow[] = [...args.nextTombstones.values()].map((tb) => [
			tb.table,
			tb.keyJson,
			String(tb.boundary),
			String(tb.deletedAt),
		])
		while (tombLines.length < args.prevTombstoneRowCount) tombLines.push(['', '', '', ''])
		if (tombLines.length > 0)
			requests.push(
				gridRangeRequest(
					tombSheetId,
					1,
					1 + tombLines.length,
					0,
					TOMBSTONE_COLUMNS.length,
					tombLines
				)
			)
		const newMeta: CacheMeta = { ...args.meta, boundary: args.newBoundary }
		requests.push(
			gridRangeRequest(
				metaSheetId,
				1,
				1 + this.metaCells(newMeta).length,
				0,
				META_COLUMNS.length,
				this.metaCells(newMeta)
			)
		)
		if ((args.extraReceipts?.length ?? 0) > 0 || args.receiptsDirty === true) {
			// Rewrite the full receipt set whenever this publication carries
			// receipts (new inserts and/or deleted-flag updates), so a
			// delete-after-insert retry outcome persists in the same batch.
			const sheetId = await this.sheetId(SHEETS_CACHE_RECEIPTS_SHEET)
			const all = [...(args.prevReceipts ?? []), ...(args.extraReceipts ?? [])]
			const lines: CellRow[] = all.map((r) => [
				r.namespace,
				r.table,
				r.creationRequestId,
				r.serverKeyJson,
				r.fingerprint,
				String(r.createdAt),
				String(r.expiresAt),
				r.deleted ? '1' : '0',
			])
			if (lines.length > 0)
				requests.push(
					gridRangeRequest(sheetId, 1, 1 + lines.length, 0, RECEIPT_COLUMNS.length, lines)
				)
		}
		return requests
	}

	/** Scan + publish observed state; returns the observation for this operation. */
	private async observeLocked(): Promise<{
		meta: CacheMeta
		prevObserved: Map<string, ObservedEntry>
		prevTombstones: Map<string, Tombstone>
		nextObserved: Map<string, ObservedEntry>
		nextTombstones: Map<string, Tombstone>
		scan: Awaited<ReturnType<SheetsCacheServer['scanAll']>>
		newBoundary: number
	}> {
		const meta = await this.loadMeta()
		if (meta.schemaGeneration && meta.schemaGeneration !== this.opts.descriptor.schemaGeneration)
			throw new CacheSyncResetError(
				`cache-sync schema generation '${meta.schemaGeneration}' differs from descriptor '${this.opts.descriptor.schemaGeneration}'; full re-download required.`
			)
		const prevObserved = await this.loadObserved()
		const prevTombstones = await this.loadTombstones()
		const scan = await this.scanAll()
		const candidate = this.observedFromScan(scan, meta.boundary + 1)
		const changed = new Set<string>()
		for (const [k, e] of candidate) {
			const p = prevObserved.get(k)
			if (!p || p.fingerprint !== e.fingerprint) changed.add(k)
		}
		for (const k of prevObserved.keys()) if (!candidate.has(k)) changed.add(k)
		if (changed.size === 0) {
			return {
				meta,
				prevObserved,
				prevTombstones,
				nextObserved: prevObserved,
				nextTombstones: prevTombstones,
				scan,
				newBoundary: meta.boundary,
			}
		}
		const newBoundary = meta.boundary + 1
		const nextObserved = new Map<string, ObservedEntry>()
		for (const [k, e] of candidate) {
			const p = prevObserved.get(k)
			nextObserved.set(k, {
				...e,
				boundary: changed.has(k) ? newBoundary : (p?.boundary ?? newBoundary),
			})
		}
		const nextTombstones = new Map(prevTombstones)
		for (const [k, p] of prevObserved) {
			if (candidate.has(k)) continue
			nextTombstones.set(k, {
				table: p.table,
				keyJson: p.keyJson,
				boundary: newBoundary,
				deletedAt: this.now(),
			})
		}
		for (const k of candidate.keys()) nextTombstones.delete(k)
		const requests = await this.planCompanionRequests({
			prevObserved,
			prevTombstones,
			prevObservedRowCount: prevObserved.size,
			prevTombstoneRowCount: prevTombstones.size,
			nextObserved,
			nextTombstones,
			meta,
			newBoundary,
		})
		this.assertBatchLimits(requests, 'cache-observe')
		await this.cacheBatch().batchUpdate(this.opts.spreadsheetId, requests)
		return {
			meta: { ...meta, boundary: newBoundary },
			prevObserved,
			prevTombstones,
			nextObserved,
			nextTombstones,
			scan,
			newBoundary,
		}
	}

	private changesSince(
		prevObserved: Map<string, ObservedEntry>,
		prevTombstones: Map<string, Tombstone>,
		nextObserved: Map<string, ObservedEntry>,
		nextTombstones: Map<string, Tombstone>,
		fromBoundary: number
	): CacheSyncRemoteChange[] {
		// Boundary-driven: every identity whose last observed boundary is
		// strictly newer than the client's cursor is reported with its
		// current state — whether the change was published by this scan or
		// by an earlier one the client has not yet consumed (e.g. an
		// observation published during a conflicted pull, or a push whose
		// acknowledgement was lost). Identity present in observed ->
		// current row; identity tombstoned -> deletion.
		const out: CacheSyncRemoteChange[] = []
		for (const e of nextObserved.values()) {
			if (e.boundary <= fromBoundary) continue
			const t = tableDescriptor(this.opts.descriptor, e.table)
			out.push({
				table: e.table,
				key: keyOfRow(e.row, t),
				row: { ...e.row },
				changedAt: e.boundary,
			})
		}
		for (const [k, tb] of nextTombstones) {
			if (tb.boundary <= fromBoundary) continue
			if (nextObserved.has(k)) continue
			out.push({ table: tb.table, key: JSON.parse(tb.keyJson), row: null, changedAt: tb.boundary })
		}
		void prevObserved
		void prevTombstones
		out.sort((a, b) => a.changedAt - b.changedAt)
		return out
	}

	private cursorPayload(
		boundary: number,
		extra?: Partial<CacheSyncCursorPayload>
	): CacheSyncCursorPayload {
		return {
			storeId: this.opts.descriptor.storeId,
			schemaGeneration: this.opts.descriptor.schemaGeneration,
			authGeneration: this.authGeneration(),
			retentionEpoch: extra?.retentionEpoch ?? 0,
			boundary,
			...extra,
		}
	}

	private checkBoundary(payload: CacheSyncCursorPayload, meta: CacheMeta): void {
		if (payload.boundary < meta.oldestBoundary)
			throw new CacheSyncResetError(
				`cache-sync cursor expired (boundary ${payload.boundary} < oldest retained ${meta.oldestBoundary}); a full re-download is required.`
			)
	}

	/**
	 * Scope assertion for Sheets cursors: store/schema/auth-generation
	 * mismatches are reset-required (full re-download, pending edits
	 * preserved), NOT protocol errors — the browser cache only stages a
	 * re-download on `CacheSyncResetError`.
	 */
	private assertCursorScope(
		cursor: string,
		want: { storeId: string; schemaGeneration: string; authGeneration: string },
		what = 'cursor'
	): CacheSyncCursorPayload {
		const p = decodeCacheSyncCursor(cursor)
		if (p.storeId !== want.storeId)
			throw new CacheSyncResetError(
				`${what} is scoped to store '${p.storeId}', not '${want.storeId}'; full re-download required.`
			)
		if (p.schemaGeneration !== want.schemaGeneration)
			throw new CacheSyncResetError(
				`${what} belongs to schema generation '${p.schemaGeneration}', not '${want.schemaGeneration}'; full re-download required.`
			)
		if (p.authGeneration !== want.authGeneration)
			throw new CacheSyncResetError(
				`${what} belongs to a different authorization generation; full re-download required.`
			)
		return p
	}

	/**
	 * Idempotent setup: validate native tables/keys/formulas, provision
	 * companion sheets (via the injected `ensureSheet` host seam), and
	 * capture the initial observed snapshot. Existing business columns and
	 * formulas are preserved; only row-identity metadata is attached.
	 */
	async setupSheetsCache(input: {
		ensureSheet(title: string, headers: readonly string[]): string
	}): Promise<SheetsCacheSetupResult> {
		await this.authorize('setup')
		this.pendingAdmissionKind = 'write'
		return this.withLock(async () => {
			const scan = await this.scanAll()
			for (const t of this.opts.descriptor.tables) {
				const meta = scan.tables.get(t.table)
				if (!meta)
					throw new SheetsError(
						'TABLE_NOT_FOUND',
						`Native table '${t.table}' not found; setupSheetsCache validates configured tables before enabling the adapter.`,
						{ spreadsheetId: this.opts.spreadsheetId, table: t.table, operation: 'cache-setup' }
					)
				validateKeys(meta, [...t.keyColumns], 'cache-setup')
				if (
					t.generatedKeyColumn &&
					!meta.columns.some((c) => c.columnName === t.generatedKeyColumn)
				)
					throw new Error(
						`cache-sync table '${t.table}' generatedKeyColumn '${t.generatedKeyColumn}' is not a native column; setupSheetsCache refuses to enable the adapter.`
					)
				for (const fk of t.foreignKeys ?? [])
					if (
						!validateCacheSyncDescriptor(this.opts.descriptor).tables.some(
							(x) => x.table === fk.referencesTable
						)
					)
						throw new Error(
							`cache-sync table '${t.table}' references unknown table '${fk.referencesTable}'.`
						)
				const rows = (scan.rowsByTable.get(t.table) ?? []).map((en) => en.row)
				const seen = new Set<string>()
				for (const row of rows) {
					validateRowKeys(row, [...t.keyColumns], { table: t.table })
					const ks = keyString(row, [...t.keyColumns])
					if (seen.has(ks))
						throw new SheetsError(
							'DUPLICATE_KEY',
							`Duplicate key ${ks} in '${t.table}': resolve duplicates before cache setup.`,
							{ table: t.table, operation: 'cache-setup' }
						)
					seen.add(ks)
				}
			}
			input.ensureSheet(SHEETS_CACHE_META_SHEET, [...META_COLUMNS])
			input.ensureSheet(SHEETS_CACHE_OBSERVED_SHEET, [...OBSERVED_COLUMNS])
			input.ensureSheet(SHEETS_CACHE_TOMBSTONES_SHEET, [...TOMBSTONE_COLUMNS])
			input.ensureSheet(SHEETS_CACHE_RECEIPTS_SHEET, [...RECEIPT_COLUMNS])
			input.ensureSheet(SHEETS_CACHE_BATCHES_SHEET, [...BATCH_COLUMNS])
			input.ensureSheet(SHEETS_CACHE_SNAPSHOTS_SHEET, [...SNAPSHOT_COLUMNS])
			for (const title of SHEETS_CACHE_COMPANION_SHEETS) this.sheetIdCache.delete(title)
			let meta: CacheMeta
			let installed = false
			try {
				meta = await this.loadMeta()
				installed = true
			} catch (e) {
				// Distinguish "never installed" (companion sheets empty) from
				// damaged state: a present-but-corrupt marker/storeId must
				// fail explicitly, never be silently overwritten.
				const metaRows = await this.readCompanion(
					SHEETS_CACHE_META_SHEET,
					META_COLUMNS.length
				).catch(() => [] as CellRow[])
				const hasAnyState = metaRows.some((r) => cellStr(r[0]) !== '')
				if (hasAnyState)
					throw new Error(
						`cache-sync companion state is damaged (${(e as Error).message}); refusing to overwrite it during setup. Repair or clear the '${SHEETS_CACHE_META_SHEET}' companion sheet explicitly, then re-run setupSheetsCache.`
					)
				meta = {
					marker: SHEETS_CACHE_MARKER,
					storeId: this.opts.descriptor.storeId,
					schemaGeneration: this.opts.descriptor.schemaGeneration,
					boundary: 0,
					retentionEpoch: 0,
					oldestBoundary: 0,
					replayEpoch: 0,
					minReplayEpoch: 0,
					installedAt: this.now(),
				}
			}
			if (meta.schemaGeneration !== this.opts.descriptor.schemaGeneration)
				meta = {
					...meta,
					schemaGeneration: this.opts.descriptor.schemaGeneration,
					boundary: meta.boundary + 1,
				}
			const prevObserved = installed ? await this.loadObserved() : new Map<string, ObservedEntry>()
			const prevTombstones = installed ? await this.loadTombstones() : new Map<string, Tombstone>()
			const nextObserved = this.observedFromScan(scan, meta.boundary + 1)
			const newBoundary = meta.boundary + 1
			for (const [k, e] of [...nextObserved]) {
				const p = prevObserved.get(k)
				nextObserved.set(k, {
					...e,
					boundary: p && p.fingerprint === e.fingerprint ? p.boundary : newBoundary,
				})
			}
			const nextTombstones = new Map(prevTombstones)
			for (const k of nextObserved.keys()) nextTombstones.delete(k)
			const requests = await this.planCompanionRequests({
				prevObserved,
				prevTombstones,
				prevObservedRowCount: prevObserved.size,
				prevTombstoneRowCount: prevTombstones.size,
				nextObserved,
				nextTombstones,
				meta,
				newBoundary,
			})
			this.assertBatchLimits(requests, 'cache-setup-publish')
			await this.cacheBatch().batchUpdate(this.opts.spreadsheetId, requests)
			// Attach row-identity developer metadata for existing rows so the
			// metadata-addressed CRUD surface (coordinated provider) can
			// target them without a separate prepareTable pass. Idempotent:
			// existing identities are found and skipped; misplaced entries
			// are removed and re-attached (mirrors keys.prepareTable).
			for (const t of this.opts.descriptor.tables) {
				const metaT = scan.tables.get(t.table)!
				const entries = scan.rowsByTable.get(t.table) ?? []
				if (entries.length === 0) continue
				const identities = entries.map(
					(en) => `${metaT.tableId}:${keyString(en.row, [...t.keyColumns])}`
				)
				const existing = await this.cacheTransport().findRowMetadata(
					this.opts.spreadsheetId,
					SHEETS_CACHE_ROW_METADATA_KEY,
					identities
				)
				const expectedRow = (id: string) =>
					entries.find((_en, i) => identities[i] === id)?.rowIndex ?? -1
				const misplaced = existing.filter((e) => e.rowIndex !== expectedRow(e.value))
				if (misplaced.length > 0)
					await this.cacheTransport().deleteRowMetadata(
						this.opts.spreadsheetId,
						misplaced.map((e) => e.metadataId)
					)
				const have = new Set(existing.filter((e) => !misplaced.includes(e)).map((e) => e.value))
				const need = entries.filter((_, i) => !have.has(identities[i] as string))
				if (need.length > 0)
					await this.cacheTransport().createRowMetadata(
						this.opts.spreadsheetId,
						need.map((en) => ({
							rowIndex: en.rowIndex,
							sheetId: metaT.sheetId,
							value: identities[entries.indexOf(en)] as string,
						}))
					)
			}
			const finalMeta = await this.loadMeta()
			return {
				descriptor: this.opts.descriptor,
				authGeneration: this.authGeneration(),
				retention: {
					retentionEpoch: finalMeta.retentionEpoch,
					oldestCursorBoundary: finalMeta.oldestBoundary,
				},
				replayEpoch: finalMeta.replayEpoch,
				observed: nextObserved.size,
			}
		})
	}

	async describe(storeId: string) {
		if (storeId !== this.opts.descriptor.storeId)
			throw new Error(`cache-sync store '${storeId}' is not served by this adapter.`)
		await this.authorize('describe')
		const describeBudget = await this.admitCacheOperation('read')
		const previousBudget = this.opBudget
		this.opBudget = describeBudget
		try {
			let installed = false
			let meta: CacheMeta | null = null
			try {
				meta = await this.loadMeta()
				installed = true
			} catch {
				installed = false
			}
			let tables = this.opts.descriptor.tables
			try {
				const discovered = await this.discover()
				tables = this.opts.descriptor.tables.filter((t) => discovered.has(t.table))
			} catch {
				/* not installed or invalid: report declared tables */
			}
			return {
				storeId: this.opts.descriptor.storeId,
				schemaGeneration: this.opts.descriptor.schemaGeneration,
				cacheable: installed,
				tables: tables.map((t) => ({ ...t, installed })),
				...(installed && meta
					? {
							retention: {
								retentionEpoch: meta.retentionEpoch,
								oldestCursorBoundary: meta.oldestBoundary,
							} satisfies CacheSyncRetentionPolicy,
							replay: {
								supported: true as const,
								replayEpoch: meta.replayEpoch,
								replayToken: cacheSyncReplayToken(meta.replayEpoch),
								retentionEpoch: meta.retentionEpoch,
								windowEpochs: this.opts.options?.retention?.retainReplayEpochs ?? 1,
							},
						}
					: {}),
				authGeneration: this.authGeneration(),
				consistencyScope: 'participating-apps' as const,
				capabilities: { pull: true, push: true, pagination: true },
			}
		} finally {
			this.opBudget = previousBudget
			this.clearAdmission(describeBudget)
			this.pendingAdmissionKind = null
		}
	}

	async pull(req: CacheSyncPullRequest): Promise<CacheSyncPullResult> {
		if (req.storeId !== this.opts.descriptor.storeId)
			throw new Error(`cache-sync store '${req.storeId}' is not served by this adapter.`)
		await this.authorize('pull')
		this.pendingAdmissionKind = 'read'
		const want = {
			storeId: this.opts.descriptor.storeId,
			schemaGeneration: this.opts.descriptor.schemaGeneration,
			authGeneration: this.authGeneration(),
		}
		return this.withLock(async () => {
			// Snapshot continuation pages serve the retained immutable record
			// WITHOUT re-observing: publishing a fresh scan mid-pagination
			// would advance the durable observed state past changes the
			// client has not received, and they would never be delivered.
			// The next incremental pull after paging observes them normally.
			if (req.pageCursor != null) {
				const meta = await this.loadMeta()
				const page = this.assertCursorScope(req.pageCursor, want, 'page cursor')
				this.checkBoundary(page, meta)
				const token = page.snapshotToken ?? ''
				const after = page.pageAfter ?? 0
				const boundary = page.boundary
				const snaps = await this.loadSnapshots()
				const rec = snaps.find((s) => s.token === token && s.expiresAt > this.now())
				if (!rec)
					throw new CacheSyncResetError(
						`cache-sync snapshot '${token}' expired or was reclaimed; restart pagination with a full download.`
					)
				const size = req.pageSize ?? 500
				const flat = rec.payload.rows
				const taken = flat.slice(after, after + size)
				const more = after + size < flat.length
				const payload = this.cursorPayload(boundary, {
					retentionEpoch: meta.retentionEpoch,
					snapshotToken: token,
					pageAfter: after + taken.length,
				})
				return {
					storeId: this.opts.descriptor.storeId,
					snapshot: true,
					rows: taken,
					deletedKeys: [],
					nextCursor: encodeCacheSyncCursor(payload),
					pageCursor: more ? encodeCacheSyncCursor(payload) : undefined,
					schemaGeneration: this.opts.descriptor.schemaGeneration,
				}
			}
			const obs = await this.observeLocked()
			const { meta, nextObserved, nextTombstones, newBoundary } = obs
			const size = req.pageSize ?? 0
			if (req.cursor == null) {
				if (size > 0) {
					const token = `snap-${newBoundary}-${this.now()}`
					const boundary = newBoundary
					const changes = this.changesSince(
						obs.prevObserved,
						obs.prevTombstones,
						nextObserved,
						nextTombstones,
						0
					)
					const rows = [...nextObserved.values()]
						.filter((e) => !req.table || e.table === req.table)
						.map((e) => ({ table: e.table, row: { ...e.row } }))
					const deletedKeys = [...nextTombstones.values()]
						.filter((t) => !req.table || t.table === req.table)
						.map((t) => ({
							table: t.table,
							key: JSON.parse(t.keyJson) as CacheSyncKey,
						}))
					const snapshot: SnapshotRecord['payload'] = { rows, deletedKeys, changes }
					await this.publishSnapshot({
						token,
						boundary: newBoundary,
						createdAt: this.now(),
						expiresAt: this.now() + this.snapshotTtlMs(),
						payload: snapshot,
					})
					const taken = rows.slice(0, size)
					const more = size < rows.length
					const payload = this.cursorPayload(boundary, {
						retentionEpoch: meta.retentionEpoch,
						snapshotToken: token,
						pageAfter: taken.length,
					})
					return {
						storeId: this.opts.descriptor.storeId,
						snapshot: true,
						rows: taken,
						deletedKeys: snapshot.deletedKeys,
						nextCursor: encodeCacheSyncCursor(payload),
						pageCursor: more ? encodeCacheSyncCursor(payload) : undefined,
						schemaGeneration: this.opts.descriptor.schemaGeneration,
					}
				}
				const rows = [...nextObserved.values()]
					.filter((e) => !req.table || e.table === req.table)
					.map((e) => ({ table: e.table, row: { ...e.row } }))
				return {
					storeId: this.opts.descriptor.storeId,
					snapshot: true,
					rows,
					deletedKeys: [],
					nextCursor: encodeCacheSyncCursor(
						this.cursorPayload(newBoundary, { retentionEpoch: meta.retentionEpoch })
					),
					schemaGeneration: this.opts.descriptor.schemaGeneration,
				}
			}
			const payload = this.assertCursorScope(req.cursor, want)
			this.checkBoundary(payload, meta)
			const changes = this.changesSince(
				obs.prevObserved,
				obs.prevTombstones,
				nextObserved,
				nextTombstones,
				payload.boundary
			)
			const rows = changes
				.filter((c) => c.row)
				.map((c) => ({ table: c.table, row: c.row as Record<string, unknown> }))
			const deletedKeys = changes.filter((c) => !c.row).map((c) => ({ table: c.table, key: c.key }))
			return {
				storeId: this.opts.descriptor.storeId,
				snapshot: false,
				rows,
				deletedKeys,
				changes,
				nextCursor: encodeCacheSyncCursor(
					this.cursorPayload(newBoundary, { retentionEpoch: meta.retentionEpoch })
				),
				schemaGeneration: this.opts.descriptor.schemaGeneration,
			}
		})
	}

	/**
	 * Rewrite a companion sheet's data rows (from row 1) in bounded chunks.
	 * Each chunk is its own native batch within the configured limits, so
	 * cleanup larger than one batch still completes — maintenance callers
	 * publish the replay rejection boundary BEFORE invoking this, so an
	 * interrupted chunked deletion can never resurrect replay eligibility.
	 */
	private async writeCompanionRows(
		title: string,
		cols: number,
		lines: CellRow[],
		prevCount: number,
		what: string
	): Promise<void> {
		const padded = [...lines]
		while (padded.length < prevCount) padded.push(Array.from({ length: cols }, () => ''))
		if (padded.length === 0) return
		const sheetId = await this.sheetId(title)
		const rowsPerCall = Math.max(1, Math.floor(this.maxCells() / Math.max(1, cols)))
		for (let start = 0; start < padded.length; start += rowsPerCall) {
			const chunk = padded.slice(start, start + rowsPerCall)
			const requests = [
				gridRangeRequest(sheetId, 1 + start, 1 + start + chunk.length, 0, cols, chunk),
			]
			this.assertBatchLimits(requests, what)
			await this.cacheBatch().batchUpdate(this.opts.spreadsheetId, requests)
		}
	}

	private async publishSnapshot(rec: SnapshotRecord): Promise<void> {
		const snaps = await this.loadSnapshots()
		const sheetId = await this.sheetId(SHEETS_CACHE_SNAPSHOTS_SHEET)
		const live = snaps.filter((s) => s.expiresAt > this.now())
		const lines = [...live, rec].map((s) => [
			s.token,
			String(s.boundary),
			String(s.createdAt),
			String(s.expiresAt),
			JSON.stringify(s.payload),
		])
		while (lines.length < snaps.length) lines.push(['', '', '', '', ''])
		const requests = [
			gridRangeRequest(sheetId, 1, 1 + lines.length, 0, SNAPSHOT_COLUMNS.length, lines),
		]
		this.assertBatchLimits(requests, 'cache-snapshot')
		await this.cacheBatch().batchUpdate(this.opts.spreadsheetId, requests)
	}

	async push(req: CacheSyncPushRequest): Promise<CacheSyncPushResult> {
		if (req.storeId !== this.opts.descriptor.storeId)
			throw new Error(`cache-sync store '${req.storeId}' is not served by this adapter.`)
		await this.authorize('push')
		this.pendingAdmissionKind = 'write'
		validateCacheSyncPushRequest(req)
		const want = {
			storeId: this.opts.descriptor.storeId,
			schemaGeneration: this.opts.descriptor.schemaGeneration,
			authGeneration: this.authGeneration(),
		}
		const batchFp = req.batchRequestId ? cacheSyncPushFingerprint(req) : null
		return this.withLock(async () => {
			const obs = await this.observeLocked()
			const { meta } = obs
			// Batch receipts are loaded once per push: replay lookup reads
			// them, and an accepted batched push rewrites the receipt sheet
			// in the SAME native batch as its business writes.
			const prevBatches = req.batchRequestId ? await this.loadBatches() : []
			if (req.batchRequestId) {
				const windowEpochs = this.opts.options?.retention?.retainReplayEpochs ?? 1
				if (
					req.replayToken !== undefined &&
					req.replayEpoch !== undefined &&
					req.replayToken !== cacheSyncReplayToken(req.replayEpoch)
				)
					throw new CacheSyncProtocolError(
						`cache-sync replay token '${req.replayToken}' does not match replay epoch ${req.replayEpoch}.`
					)
				if (req.replayEpoch !== undefined && req.replayEpoch > meta.replayEpoch)
					throw new CacheSyncProtocolError('cache-sync replay epoch has not been issued.')
				// Valid historical receipts win over the epoch window: an
				// accepted result retains its original cursor/mappings even
				// after the issuance epoch scrolls out. The epoch check is
				// the fallback for submissions whose evidence is gone.
				const existing = prevBatches.find(
					(b) =>
						b.namespace === this.ns() &&
						b.storeId === this.opts.descriptor.storeId &&
						b.batchRequestId === req.batchRequestId
				)
				if (existing) {
					if (existing.fingerprint !== batchFp)
						throw new CacheSyncProtocolError(
							`cache-sync batchRequestId '${req.batchRequestId}' was already used with a different payload (incompatible reuse).`
						)
					if (existing.schemaGeneration !== this.opts.descriptor.schemaGeneration)
						throw new CacheSyncProtocolError(
							`cache-sync batchRequestId '${req.batchRequestId}' belongs to schema generation '${existing.schemaGeneration}'.`
						)
					if (existing.expiresAt <= this.now())
						throw new CacheSyncProtocolError(
							`cache-sync batchRequestId '${req.batchRequestId}' receipt expired; explicit reconciliation required.`
						)
					return JSON.parse(existing.resultJson) as CacheSyncPushResult
				}
				if (
					req.replayEpoch !== undefined &&
					req.replayEpoch < Math.max(meta.minReplayEpoch, meta.replayEpoch - windowEpochs + 1)
				)
					throw new CacheSyncProtocolError(
						`cache-sync replay expired: request epoch ${req.replayEpoch} predates current issuance epoch ${meta.replayEpoch}; explicit reconciliation required (never re-executed).`
					)
			}
			let refBoundary = 0
			if (req.referenceCursor != null) {
				const p = this.assertCursorScope(req.referenceCursor, want, 'reference cursor')
				this.checkBoundary(p, meta)
				refBoundary = p.boundary
			}
			const prePushChanges = this.changesSince(
				obs.prevObserved,
				obs.prevTombstones,
				obs.nextObserved,
				obs.nextTombstones,
				refBoundary
			)
			// Conflict detection is boundary-based, not diff-based: an entry
			// whose observed boundary is newer than the client's reference
			// cursor counts as remotely changed even when it was published
			// by an earlier operation (this scan's prev already includes it).
			const changedKeys = new Set<string>(
				prePushChanges.map((c) => `${c.table} ${cacheSyncKeyString(c.key)}`)
			)
			for (const e of obs.nextObserved.values())
				if (e.boundary > refBoundary)
					changedKeys.add(`${e.table} ${cacheSyncKeyString(JSON.parse(e.keyJson) as CacheSyncKey)}`)
			for (const tb of obs.nextTombstones.values())
				if (tb.boundary > refBoundary)
					changedKeys.add(
						`${tb.table} ${cacheSyncKeyString(JSON.parse(tb.keyJson) as CacheSyncKey)}`
					)
			const ordered = orderCacheSyncChanges(req.changes, this.opts.descriptor)
			const receipts = await this.loadReceipts()
			// The terminal result committed with the batch carries the planned
			// boundary cursor (obs.newBoundary + 1): no other writer can
			// advance it between planning and commit under the lock, and the
			// cursor stays safe even if the post-commit observe advances
			// further. The receipt is built below, after planning, so it
			// serializes the final planned result (same native batch).
			const plannedAccepted: CacheSyncPushAccepted = {
				status: 'accepted',
				storeId: this.opts.descriptor.storeId,
				nextCursor: encodeCacheSyncCursor(
					this.cursorPayload(obs.newBoundary + 1, { retentionEpoch: meta.retentionEpoch })
				),
				prePushChanges,
				mappings: [],
				acceptedRows: [],
				affected: 0,
				noOps: [],
			}
			const plan = await this.planPush({
				req,
				ordered,
				obs,
				changedKeys,
				receipts,
			})
			plannedAccepted.mappings = plan.mappings
			plannedAccepted.acceptedRows = plan.acceptedRows
			plannedAccepted.noOps = plan.noOps
			plannedAccepted.affected = plan.affected
			// Append the whole-batch terminal receipt to the SAME native batch
			// (built here, after planning, so it serializes the final result).
			if (req.batchRequestId && batchFp && !plan.refused) {
				const sheetId = await this.sheetId(SHEETS_CACHE_BATCHES_SHEET)
				const retainMs =
					this.opts.options?.retention?.retainCreationReceiptsMs ??
					SHEETS_CACHE_DEFAULT_RETENTION_MS
				const lines: CellRow[] = prevBatches.map((b) => [
					b.namespace,
					b.storeId,
					b.batchRequestId,
					b.schemaGeneration,
					b.fingerprint,
					String(b.replayEpoch),
					b.resultJson,
					String(b.createdAt),
					String(b.expiresAt),
				])
				lines.push([
					this.ns(),
					this.opts.descriptor.storeId,
					req.batchRequestId,
					this.opts.descriptor.schemaGeneration,
					batchFp,
					String(req.replayEpoch ?? meta.replayEpoch),
					JSON.stringify(plannedAccepted),
					String(this.now()),
					String(this.now() + retainMs),
				])
				plan.requests.push(
					gridRangeRequest(sheetId, 1, 1 + lines.length, 0, BATCH_COLUMNS.length, lines)
				)
			}
			if (plan.refused) {
				const refused: CacheSyncPushResult = {
					status: 'refused',
					storeId: this.opts.descriptor.storeId,
					conflicts: plan.refused.conflicts,
					prePushChanges,
				}
				if (req.batchRequestId && batchFp) {
					// Refusal receipts are best-effort: a failed receipt write
					// must never mask the refusal itself.
					try {
						await this.persistBatchReceipt({
							batchRequestId: req.batchRequestId,
							fingerprint: batchFp,
							replayEpoch: req.replayEpoch ?? meta.replayEpoch,
							result: refused,
						})
					} catch {
						/* refusal still returned; replay falls back to re-planning */
					}
				}
				return refused
			}
			try {
				this.assertBatchLimits(plan.requests, 'cache-push')
			} catch (e) {
				if (e instanceof SheetsError && e.code === 'RESOURCE_LIMIT')
					throw new CacheSyncProtocolError(e.message)
				throw e
			}
			if (plan.requests.length > 0) {
				try {
					await this.cacheBatch().batchUpdate(this.opts.spreadsheetId, plan.requests)
				} catch (e) {
					throw Object.assign(
						new Error(
							`Sheets cache push native batch outcome uncertain (${(e as Error)?.message ?? String(e)}); business writes and receipts may or may not have committed together. ` +
								`Retry recognition (creationRequestId / batchRequestId) applies; do not blindly resubmit changed payloads.`
						),
						{ indeterminate: true }
					)
				}
			}
			let acceptedRows = plan.acceptedRows
			let nextBoundary = plan.newBoundary
			try {
				const post = await this.observeLocked()
				nextBoundary = post.newBoundary
				acceptedRows = plan.acceptedRows.map((a) => {
					const t = tableDescriptor(this.opts.descriptor, a.table)
					const entry = post.nextObserved.get(
						`${a.table}\u0000${JSON.stringify(cacheSyncKeyToArray(keyOfRow(a.row, t)))}`
					)
					return entry ? { table: a.table, key: a.key, row: { ...entry.row } } : a
				})
			} catch (e) {
				throw Object.assign(
					new Error(
						`Sheets cache push committed but post-commit result capture failed (${(e as Error)?.message ?? String(e)}); ` +
							`the outcome is indeterminate — reconcile by pull/receipts before retrying (never re-append blindly).`
					),
					{ indeterminate: true }
				)
			}
			// When the terminal receipt committed in-batch, the live response IS
			// the recorded result (byte-identical first/replay). The post-commit
			// observe above still ran and published any value refinements it
			// found (e.g. formula outcomes) at a newer boundary; the next pull
			// from the returned cursor delivers them.
			if (req.batchRequestId && batchFp) return plannedAccepted
			const accepted: CacheSyncPushAccepted = {
				status: 'accepted',
				storeId: this.opts.descriptor.storeId,
				nextCursor: encodeCacheSyncCursor(
					this.cursorPayload(nextBoundary, { retentionEpoch: meta.retentionEpoch })
				),
				prePushChanges,
				mappings: plan.mappings,
				acceptedRows,
				affected: plan.affected,
				noOps: plan.noOps,
			}
			// The whole-batch terminal receipt (when requested) already
			// committed in the same native batch as the business writes (built
			// in push() after planning); no second write here — a receipt
			// failure cannot strand a committed push.
			return accepted
		})
	}

	private async planPush(args: {
		req: CacheSyncPushRequest
		ordered: readonly CacheSyncChange[]
		obs: Awaited<ReturnType<SheetsCacheServer['observeLocked']>>
		changedKeys: Set<string>
		receipts: CreationReceipt[]
	}): Promise<{
		refused?: { conflicts: CacheSyncConflict[] }
		requests: CoordNativeRequest[]
		mappings: CacheSyncIdMapping[]
		acceptedRows: CacheSyncPushAccepted['acceptedRows']
		noOps: CacheSyncPushAccepted['noOps']
		affected: number
		newBoundary: number
	}> {
		const { ordered, obs, changedKeys, receipts } = args
		const conflicts: CacheSyncConflict[] = []
		const mappings: CacheSyncIdMapping[] = []
		const acceptedRows: CacheSyncPushAccepted['acceptedRows'][number][] = []
		const noOps: CacheSyncPushAccepted['noOps'][number][] = []
		let affected = 0
		const requests: CoordNativeRequest[] = []
		const newBoundary = obs.newBoundary + 1
		const working = new Map<string, ObservedEntry>()
		for (const [k, e] of obs.nextObserved) working.set(k, { ...e })
		const workingTombstones = new Map<string, Tombstone>(obs.nextTombstones)
		const entryFor = (table: string, key: CacheSyncKey) =>
			working.get(`${table}\u0000${JSON.stringify(cacheSyncKeyToArray(key))}`)
		const receiptById = new Map(
			receipts.map((r) => [`${r.namespace}\u0000${r.table}\u0000${r.creationRequestId}`, r])
		)
		const retryKeys = new Set<string>()
		const remappedByTemp = new Map<string, CacheSyncKey>()
		for (const c of ordered) {
			if (c.op !== 'insert' || !c.creationRequestId) continue
			const receipt = receiptById.get(`${this.ns()}\u0000${c.table}\u0000${c.creationRequestId}`)
			if (!receipt) {
				// A negotiated submission issued under an older epoch whose
				// creation evidence is gone (expired receipt reclaimed by
				// maintenance) can no longer distinguish "never sent" from
				// "committed but evidence reclaimed" — cursor movement alone
				// cannot establish replay eligibility. Require explicit
				// reconciliation instead of a blind second append
				// (harden-sheets-sync-recovery). Submissions issued at the
				// current epoch (no receipt yet, nothing reclaimed) and
				// legacy un-negotiated pushes (the durable journal never
				// resends an uncertain legacy submission) proceed.
				if (args.req.replayEpoch !== undefined && args.req.replayEpoch < obs.meta.replayEpoch) {
					conflicts.push({
						table: c.table,
						key: c.key,
						op: c.op,
						remoteRow: null,
						localRow: (c.row ?? null) as Record<string, unknown> | null,
						reason: 'expired-receipt',
						message: `creationRequestId '${c.creationRequestId}' has no retained receipt and the replay boundary has advanced (epoch ${obs.meta.replayEpoch}); explicit reconciliation required (never blindly retried).`,
					})
				}
				continue
			}
			if (receipt.expiresAt <= this.now()) {
				conflicts.push({
					table: c.table,
					key: c.key,
					op: c.op,
					remoteRow: null,
					localRow: (c.row ?? null) as Record<string, unknown> | null,
					reason: 'expired-receipt',
					message: `creationRequestId '${c.creationRequestId}' receipt expired; explicit reconciliation required (never blindly retried).`,
				})
				continue
			}
			if (receipt.fingerprint !== fingerprintRow(c.row as Record<string, unknown>, c.fields)) {
				conflicts.push({
					table: c.table,
					key: c.key,
					op: c.op,
					remoteRow: null,
					localRow: (c.row ?? null) as Record<string, unknown> | null,
					reason: 'creation-request-reused',
					message: `creationRequestId '${c.creationRequestId}' was already used with different content.`,
				})
				continue
			}
			const remote = entryFor(c.table, receipt.serverKey)?.row ?? null
			mappings.push({
				table: c.table,
				temporaryKey: c.key,
				serverKey: receipt.serverKey,
				creationRequestId: c.creationRequestId,
				row: remote ? { ...remote } : undefined,
				deleted: !remote,
			})
			remappedByTemp.set(`${c.table} ${cacheSyncKeyString(c.key)}`, receipt.serverKey)
			noOps.push({ table: c.table, key: c.key, op: c.op, reason: 'creation-retry' })
			retryKeys.add(`${c.table} ${cacheSyncKeyString(c.key)}`)
		}
		if (conflicts.length > 0)
			return {
				refused: { conflicts: conflicts.sort(stableConflictOrder) },
				requests: [],
				mappings: [],
				acceptedRows: [],
				noOps: [],
				affected: 0,
				newBoundary,
			}
		const counters = new Map<string, number>()
		for (const t of this.opts.descriptor.tables) {
			if (!t.generatedKeyColumn) continue
			let mx = 0
			for (const e of working.values())
				if (e.table === t.table && typeof e.row[t.generatedKeyColumn] === 'number')
					mx = Math.max(mx, e.row[t.generatedKeyColumn] as number)
			counters.set(t.table, mx)
		}
		const appendCursor = new Map<string, number>()
		const newReceipts: CreationReceipt[] = []
		let receiptsDirty = false

		for (const change of ordered) {
			const tag = `${change.table} ${cacheSyncKeyString(change.key)}`
			if (retryKeys.has(tag)) continue
			const t = tableDescriptor(this.opts.descriptor, change.table)
			const meta = obs.scan.tables.get(change.table)!
			const formulas = obs.scan.formulasByTable.get(change.table) ?? new Set<string>()
			if (change.op === 'insert') {
				const exists = t.generatedKeyColumn ? undefined : entryFor(change.table, change.key)
				if (exists) {
					const fields = Object.keys(change.row ?? {})
					if (!cacheSyncFieldsEqual(exists.row, change.row as Record<string, unknown>, fields, t)) {
						conflicts.push({
							table: change.table,
							key: change.key,
							op: change.op,
							remoteRow: { ...exists.row },
							localRow: (change.row ?? null) as Record<string, unknown> | null,
							reason: 'remote-changed',
						})
					} else {
						noOps.push({
							table: change.table,
							key: change.key,
							op: change.op,
							reason: 'desired-state',
						})
						acceptedRows.push({ table: change.table, key: change.key, row: { ...exists.row } })
					}
					continue
				}
				let rowIn = remapCacheSyncKeys(
					{ ...(change.row as Record<string, unknown>) },
					mappings,
					this.opts.descriptor,
					change.table
				) as Record<string, unknown>
				let serverKey: CacheSyncKey = change.key
				if (t.generatedKeyColumn) {
					const next = (counters.get(change.table) ?? 0) + 1
					counters.set(change.table, next)
					rowIn = { ...rowIn, [t.generatedKeyColumn]: next }
					serverKey = next
				}
				for (const col of meta.columns) {
					if (!formulas.has(col.columnName)) continue
					const v = (change.row as Record<string, unknown>)?.[col.columnName]
					if (v !== undefined && v !== null && v !== '')
						throw new SheetsError(
							'FORMULA_CELL',
							`Refusing to overwrite formula column '${col.columnName}' in '${change.table}'.`,
							{
								spreadsheetId: this.opts.spreadsheetId,
								table: change.table,
								column: col.columnName,
								operation: 'insert',
							}
						)
				}
				const sparse = meta.columns.map((c) => {
					if (formulas.has(c.columnName)) return null
					const v = rowIn[c.columnName]
					return v === undefined || v === null ? '' : v
				})
				requests.push({
					appendCells: {
						sheetId: meta.sheetId,
						tableId: meta.tableId,
						rows: [{ values: sparse.map((v) => toUserEntered(v)) }],
						fields: 'userEnteredValue',
					},
				})
				const base = appendCursor.get(change.table) ?? meta.gridRange.endRowIndex
				const appendRow = base + 1
				appendCursor.set(change.table, base + 1)
				requests.push({
					createDeveloperMetadata: {
						developerMetadata: {
							metadataKey: SHEETS_CACHE_ROW_METADATA_KEY,
							metadataValue: `${meta.tableId}:${keyString(rowIn, [...t.keyColumns])}`,
							location: { row: appendRow, sheetId: meta.sheetId },
							visibility: 'DOCUMENT',
						},
					},
				})
				affected++
				acceptedRows.push({ table: change.table, key: serverKey, row: { ...rowIn } })
				const keyJson = JSON.stringify(cacheSyncKeyToArray(serverKey))
				working.set(`${change.table}\u0000${keyJson}`, {
					table: change.table,
					tableId: meta.tableId,
					keyJson,
					row: { ...rowIn },
					fingerprint: fingerprintRow(rowIn),
					boundary: newBoundary,
					rowIndex: appendRow,
				})
				workingTombstones.delete(`${change.table}\u0000${keyJson}`)
				if (t.generatedKeyColumn) {
					mappings.push({
						table: change.table,
						temporaryKey: change.key,
						serverKey,
						creationRequestId: change.creationRequestId,
						row: { ...rowIn },
					})
					remappedByTemp.set(tag, serverKey)
				}
				// Creation receipts persist for EVERY insert (generated and
				// supplied keys alike): retry recognition, delete-after-insert
				// outcomes, and incompatible-reuse refusal must not depend on
				// the key strategy.
				if (change.creationRequestId)
					newReceipts.push({
						namespace: this.ns(),
						table: change.table,
						creationRequestId: change.creationRequestId,
						serverKey,
						serverKeyJson: JSON.stringify(cacheSyncKeyToArray(serverKey)),
						fingerprint: fingerprintRow(change.row as Record<string, unknown>, change.fields),
						createdAt: this.now(),
						expiresAt:
							this.now() +
							(this.opts.options?.retention?.retainCreationReceiptsMs ??
								SHEETS_CACHE_DEFAULT_RETENTION_MS),
						deleted: false,
					})
				continue
			}

			const srvKey = remappedByTemp.get(tag) ?? change.key
			const srvTag = `${change.table} ${cacheSyncKeyString(srvKey)}`
			const remoteEntry = entryFor(change.table, srvKey)
			const remote = remoteEntry?.row
			const remotelyChanged = changedKeys.has(tag) || changedKeys.has(srvTag)
			if (change.op === 'delete') {
				if (!remote) {
					noOps.push({
						table: change.table,
						key: change.key,
						op: 'delete',
						reason: 'already-absent',
					})
					continue
				}
				if (remotelyChanged) {
					conflicts.push({
						table: change.table,
						key: change.key,
						op: 'delete',
						remoteRow: { ...remote },
						localRow: null,
						reason: 'remote-changed',
					})
					continue
				}
				const rowIndex = remoteEntry!.rowIndex - 1
				requests.push(
					gridRangeRequest(
						meta.sheetId,
						rowIndex,
						rowIndex + 1,
						meta.gridRange.startColumnIndex,
						meta.gridRange.startColumnIndex + meta.columns.length,
						[meta.columns.map(() => '')]
					)
				)
				affected++
				const wkey = `${change.table}\u0000${remoteEntry!.keyJson}`
				working.delete(wkey)
				workingTombstones.set(wkey, {
					table: change.table,
					keyJson: remoteEntry!.keyJson,
					boundary: newBoundary,
					deletedAt: this.now(),
				})
				// Receipts for this identity survive with deleted=true so a
				// later creation retry returns the deleted outcome (covers
				// receipts created in this batch and pre-existing ones).
				for (const r of [...newReceipts, ...receipts])
					if (
						r.table === change.table &&
						JSON.stringify(cacheSyncKeyToArray(r.serverKey)) === remoteEntry!.keyJson &&
						!r.deleted
					) {
						r.deleted = true
						receiptsDirty = true
					}
				continue
			}
			if (remotelyChanged) {
				const fields = change.fields ?? Object.keys(change.row ?? {})
				if (!remote) {
					conflicts.push({
						table: change.table,
						key: change.key,
						op: 'update',
						remoteRow: null,
						localRow: (change.row ?? null) as Record<string, unknown> | null,
						reason: 'remote-deleted',
					})
				} else if (
					!cacheSyncFieldsEqual(remote, change.row as Record<string, unknown>, fields, t)
				) {
					conflicts.push({
						table: change.table,
						key: change.key,
						op: 'update',
						remoteRow: { ...remote },
						localRow: (change.row ?? null) as Record<string, unknown> | null,
						reason: 'remote-changed',
					})
				} else {
					noOps.push({
						table: change.table,
						key: change.key,
						op: 'update',
						reason: 'desired-state',
					})
					acceptedRows.push({ table: change.table, key: srvKey, row: { ...remote } })
				}
				continue
			}
			if (!remote) {
				conflicts.push({
					table: change.table,
					key: change.key,
					op: 'update',
					remoteRow: null,
					localRow: (change.row ?? null) as Record<string, unknown> | null,
					reason: 'remote-deleted',
				})
				continue
			}
			const fields = change.fields ?? Object.keys(change.row ?? {})
			const patch: Record<string, unknown> = {}
			for (const f of fields)
				if (!t.keyColumns.includes(f)) patch[f] = (change.row as Record<string, unknown>)[f]
			for (const f of Object.keys(patch))
				if (formulas.has(f))
					throw new SheetsError(
						'FORMULA_CELL',
						`Refusing to overwrite formula column '${f}' in '${change.table}'.`,
						{
							spreadsheetId: this.opts.spreadsheetId,
							table: change.table,
							column: f,
							operation: 'update',
						}
					)
			const sparse = meta.columns.map((c) => {
				if (!(c.columnName in patch)) return null
				const v = patch[c.columnName]
				if (v === undefined) return null
				if (v === null) return ''
				return v
			})
			const rowIndex = remoteEntry!.rowIndex - 1
			requests.push(
				gridRangeRequest(
					meta.sheetId,
					rowIndex,
					rowIndex + 1,
					meta.gridRange.startColumnIndex,
					meta.gridRange.startColumnIndex + meta.columns.length,
					[sparse]
				)
			)
			affected++
			const canonical = { ...remote, ...patch }
			acceptedRows.push({ table: change.table, key: srvKey, row: canonical })
			working.set(`${change.table}\u0000${remoteEntry!.keyJson}`, {
				...remoteEntry!,
				row: canonical,
				fingerprint: fingerprintRow(canonical),
				boundary: newBoundary,
			})
		}
		if (conflicts.length > 0)
			return {
				refused: { conflicts: conflicts.sort(stableConflictOrder) },
				requests: [],
				mappings: [],
				acceptedRows: [],
				noOps: [],
				affected: 0,
				newBoundary,
			}
		// FK integrity: every non-null declared reference in the working
		// state must resolve (covers temp-remapped parents and external
		// parents alike; missing references reject before mutation).
		for (const e of working.values()) {
			const t = tableDescriptor(this.opts.descriptor, e.table)
			for (const fk of t.foreignKeys ?? []) {
				if (fk.columns.length !== 1) continue
				const v = e.row[fk.columns[0] as string]
				if (v === null || v === undefined) continue
				const refT = tableDescriptor(this.opts.descriptor, fk.referencesTable)
				const refKeyJson = JSON.stringify(
					fk.referencesColumns.map((c) => (c === refT.keyColumns[0] ? v : undefined))
				)
				if (!refT.keyColumns.length || fk.referencesColumns[0] !== refT.keyColumns[0]) continue
				if (!working.has(`${fk.referencesTable}\u0000${refKeyJson}`))
					throw new CacheSyncProtocolError(
						`cache-sync foreign-key violation: '${e.table}' row ${e.keyJson} references missing '${fk.referencesTable}' key ${refKeyJson}; batch rejected before mutation.`
					)
			}
		}
		const companion = await this.planCompanionRequests({
			prevObserved: obs.nextObserved,
			prevTombstones: obs.nextTombstones,
			prevObservedRowCount: (
				await this.readCompanion(SHEETS_CACHE_OBSERVED_SHEET, OBSERVED_COLUMNS.length)
			).length,
			prevTombstoneRowCount: (
				await this.readCompanion(SHEETS_CACHE_TOMBSTONES_SHEET, TOMBSTONE_COLUMNS.length)
			).length,
			nextObserved: working,
			nextTombstones: workingTombstones,
			meta: obs.meta,
			newBoundary,
			extraReceipts: newReceipts,
			prevReceipts: receipts,
			receiptsDirty,
		})
		requests.push(...companion)
		// The whole-batch terminal receipt is appended by push() AFTER planning
		// (it serializes the final planned result); see push().
		return { requests, mappings, acceptedRows, noOps, affected, newBoundary }
	}

	private async persistBatchReceipt(args: {
		batchRequestId: string
		fingerprint: string
		replayEpoch: number
		result: CacheSyncPushResult
	}): Promise<void> {
		const batches = await this.loadBatches()
		const sheetId = await this.sheetId(SHEETS_CACHE_BATCHES_SHEET)
		const retainMs =
			this.opts.options?.retention?.retainCreationReceiptsMs ?? SHEETS_CACHE_DEFAULT_RETENTION_MS
		const lines: CellRow[] = batches.map((b) => [
			b.namespace,
			b.storeId,
			b.batchRequestId,
			b.schemaGeneration,
			b.fingerprint,
			String(b.replayEpoch),
			b.resultJson,
			String(b.createdAt),
			String(b.expiresAt),
		])
		lines.push([
			this.ns(),
			this.opts.descriptor.storeId,
			args.batchRequestId,
			this.opts.descriptor.schemaGeneration,
			args.fingerprint,
			String(args.replayEpoch),
			JSON.stringify(args.result),
			String(this.now()),
			String(this.now() + retainMs),
		])
		const requests = [
			gridRangeRequest(sheetId, 1, 1 + lines.length, 0, BATCH_COLUMNS.length, lines),
		]
		this.assertBatchLimits(requests, 'cache-batch-receipt')
		await this.cacheBatch().batchUpdate(this.opts.spreadsheetId, requests)
	}

	async maintain(retention?: SheetsCacheMaintainOptions): Promise<CacheSyncRetentionPolicy> {
		await this.authorize('maintain')
		this.pendingAdmissionKind = 'write'
		return this.withLock(async () => {
			const { meta } = await this.observeLocked()
			const retainOps = retention?.retainOps ?? this.opts.options?.retention?.retainOps ?? 100_000
			const floor = Math.max(meta.oldestBoundary, meta.boundary - retainOps)
			const advanced = floor > meta.oldestBoundary
			const now = this.now()
			// Replay-evidence reclamation is coupled to a durable rejection
			// boundary (harden-sheets-sync-recovery): reclaiming the last
			// receipts that could deduplicate a submission atomically
			// invalidates its replay eligibility, independently of cursor
			// retention. The boundary (replayEpoch + 1) is published BEFORE
			// any evidence is deleted, so an interrupted maintenance can
			// never leave a retry looking brand-new; valid receipts still
			// present are honored by push() ahead of the epoch fallback.
			const receipts = await this.loadReceipts()
			const keepReceipts = receipts.filter((r) => r.expiresAt > now)
			const retainReplayEpochs =
				retention?.retainReplayEpochs ?? this.opts.options?.retention?.retainReplayEpochs ?? 1
			const replayFloor = meta.replayEpoch - retainReplayEpochs + 1
			const batches = await this.loadBatches()
			const keepBatches = batches.filter((b) => b.replayEpoch >= replayFloor && b.expiresAt > now)
			const evidenceReclaimed =
				keepReceipts.length !== receipts.length || keepBatches.length !== batches.length
			let replayEpochNow = meta.replayEpoch
			let boundaryPublished = false
			if (evidenceReclaimed) {
				replayEpochNow = meta.replayEpoch + 1
				const boundaryMeta: CacheMeta = {
					...meta,
					replayEpoch: replayEpochNow,
					minReplayEpoch: replayEpochNow,
				}
				const sheetId = await this.sheetId(SHEETS_CACHE_META_SHEET)
				const requests = [
					gridRangeRequest(
						sheetId,
						1,
						1 + this.metaCells(boundaryMeta).length,
						0,
						META_COLUMNS.length,
						this.metaCells(boundaryMeta)
					),
				]
				this.assertBatchLimits(requests, 'cache-maintain-replay-boundary')
				await this.cacheBatch().batchUpdate(this.opts.spreadsheetId, requests)
				boundaryPublished = true
			}
			const snaps = await this.loadSnapshots()
			const keepSnaps = snaps.filter((s) => s.expiresAt > now)
			if (keepSnaps.length !== snaps.length) {
				const sheetId = await this.sheetId(SHEETS_CACHE_SNAPSHOTS_SHEET)
				const lines: CellRow[] = keepSnaps.map((s) => [
					s.token,
					String(s.boundary),
					String(s.createdAt),
					String(s.expiresAt),
					JSON.stringify(s.payload),
				])
				while (lines.length < snaps.length) lines.push(['', '', '', '', ''])
				const requests = [
					gridRangeRequest(sheetId, 1, 1 + lines.length, 0, SNAPSHOT_COLUMNS.length, lines),
				]
				this.assertBatchLimits(requests, 'cache-maintain-snapshots')
				await this.cacheBatch().batchUpdate(this.opts.spreadsheetId, requests)
			}
			// Reclaim tombstones at/below the retained floor or older than
			// the tombstone retention window, so deletion history cannot
			// grow without bound. Cursors at/above the floor are unaffected:
			// a tombstone at or below the floor describes history no valid
			// cursor can still need.
			const tombstones = await this.loadTombstones()
			const tombRetainMs =
				retention?.retainTombstonesMs ??
				this.opts.options?.retention?.retainTombstonesMs ??
				this.opts.options?.retention?.retainCreationReceiptsMs ??
				SHEETS_CACHE_DEFAULT_RETENTION_MS
			const keepTombstones = [...tombstones.values()].filter(
				(tb) => tb.boundary > floor && now - tb.deletedAt < tombRetainMs
			)
			// Age-based reclamation must not silently orphan valid cursors:
			// raising the retained floor to the highest reclaimed boundary
			// makes older cursors reset-required instead of losing the
			// deletion forever.
			const droppedTombBoundaries = [...tombstones.values()]
				.filter((tb) => !keepTombstones.includes(tb))
				.map((tb) => tb.boundary)
			const tombFloor = droppedTombBoundaries.reduce((max, b) => Math.max(max, b), floor)
			if (keepTombstones.length !== tombstones.size) {
				const sheetId = await this.sheetId(SHEETS_CACHE_TOMBSTONES_SHEET)
				const lines: CellRow[] = keepTombstones.map((tb) => [
					tb.table,
					tb.keyJson,
					String(tb.boundary),
					String(tb.deletedAt),
				])
				while (lines.length < tombstones.size) lines.push(['', '', '', ''])
				const requests = [
					gridRangeRequest(sheetId, 1, 1 + lines.length, 0, TOMBSTONE_COLUMNS.length, lines),
				]
				this.assertBatchLimits(requests, 'cache-maintain-tombstones')
				await this.cacheBatch().batchUpdate(this.opts.spreadsheetId, requests)
			}
			if (keepReceipts.length !== receipts.length) {
				const lines: CellRow[] = keepReceipts.map((r) => [
					r.namespace,
					r.table,
					r.creationRequestId,
					r.serverKeyJson,
					r.fingerprint,
					String(r.createdAt),
					String(r.expiresAt),
					r.deleted ? '1' : '0',
				])
				await this.writeCompanionRows(
					SHEETS_CACHE_RECEIPTS_SHEET,
					RECEIPT_COLUMNS.length,
					lines,
					receipts.length,
					'cache-maintain-receipts'
				)
			}
			if (keepBatches.length !== batches.length) {
				const lines: CellRow[] = keepBatches.map((b) => [
					b.namespace,
					b.storeId,
					b.batchRequestId,
					b.schemaGeneration,
					b.fingerprint,
					String(b.replayEpoch),
					b.resultJson,
					String(b.createdAt),
					String(b.expiresAt),
				])
				await this.writeCompanionRows(
					SHEETS_CACHE_BATCHES_SHEET,
					BATCH_COLUMNS.length,
					lines,
					batches.length,
					'cache-maintain-batches'
				)
			}
			const reclaimed =
				keepSnaps.length !== snaps.length ||
				keepReceipts.length !== receipts.length ||
				keepBatches.length !== batches.length ||
				keepTombstones.length !== tombstones.size
			const effectiveFloor = Math.max(floor, tombFloor)
			const horizonAdvanced = effectiveFloor > meta.oldestBoundary
			// The replay rejection boundary was already published above when
			// evidence was reclaimed recency-independently; cursor-horizon
			// advancement advances it too. Either way it never regresses,
			// and the final meta write below carries the same value.
			const replayEpochFinal =
				advanced || horizonAdvanced
					? Math.max(replayEpochNow, meta.replayEpoch + 1)
					: replayEpochNow
			const newMeta: CacheMeta =
				advanced || reclaimed || horizonAdvanced || boundaryPublished
					? {
							...meta,
							oldestBoundary: effectiveFloor,
							retentionEpoch:
								advanced || horizonAdvanced ? meta.retentionEpoch + 1 : meta.retentionEpoch,
							replayEpoch: replayEpochFinal,
							minReplayEpoch: boundaryPublished ? replayEpochNow : meta.minReplayEpoch,
						}
					: meta
			if (newMeta !== meta) {
				const sheetId = await this.sheetId(SHEETS_CACHE_META_SHEET)
				const requests = [
					gridRangeRequest(
						sheetId,
						1,
						1 + this.metaCells(newMeta).length,
						0,
						META_COLUMNS.length,
						this.metaCells(newMeta)
					),
				]
				this.assertBatchLimits(requests, 'cache-maintain-meta')
				await this.cacheBatch().batchUpdate(this.opts.spreadsheetId, requests)
			}
			return {
				retentionEpoch: newMeta.retentionEpoch,
				oldestCursorBoundary: newMeta.oldestBoundary,
				retainOps,
			}
		})
	}
}

/** Factory mirroring `new SheetsCacheServer(...)`. */
export function createSheetsCacheServer(
	opts: ConstructorParameters<typeof SheetsCacheServer>[0]
): SheetsCacheServer {
	return new SheetsCacheServer(opts)
}

/**
 * Fixed-operation RPC dispatcher over a `SheetsCacheServer` (host mounts
 * this behind its own routing/authentication; the browser client sends
 * only `describe|pull|push|maintain` envelopes). Credentials never
 * appear in responses.
 */
export function createSheetsCacheRpcHandler(
	server: SheetsCacheServer,
	opts?: { authorize?: (req: SheetsCacheRpcRequest) => boolean | Promise<boolean> }
): (req: SheetsCacheRpcRequest) => Promise<SheetsCacheRpcResponse> {
	return async (req) => {
		if (req?.version !== 1 || typeof req.requestId !== 'string' || !req.requestId)
			return {
				version: 1,
				requestId: typeof req?.requestId === 'string' ? req.requestId : '',
				outcome: 'error',
				message: 'Malformed Sheets cache RPC request.',
			}
		try {
			if (opts?.authorize && !(await opts.authorize(req)))
				return {
					version: 1,
					requestId: req.requestId,
					outcome: 'error',
					message: 'Sheets cache RPC rejected by host authorization.',
				}
			// Pre-lock quota admission lives in SheetsCacheServer (per-call
			// budgets inside the lock); the RPC layer only maps its definite
			// deferral (caught below) onto retryAfterMs/quotaScope fields.
			switch (req.operation) {
				case 'describe':
					return {
						version: 1,
						requestId: req.requestId,
						outcome: 'ok',
						result: await server.describe(req.storeId),
					}
				case 'pull':
					return {
						version: 1,
						requestId: req.requestId,
						outcome: 'ok',
						result: await server.pull(req.payload as never),
					}
				case 'push':
					return {
						version: 1,
						requestId: req.requestId,
						outcome: 'ok',
						result: await server.push(req.payload as never),
					}
				case 'maintain':
					// Retention windows are server-configured (options.retention or a
					// direct maintain(options) call); browser payloads are ignored so a
					// client cannot move the retained cursor floor on its own.
					return {
						version: 1,
						requestId: req.requestId,
						outcome: 'ok',
						result: await server.maintain(),
					}
				default:
					return {
						version: 1,
						requestId: req.requestId,
						outcome: 'error',
						message: `Unsupported Sheets cache RPC operation '${String((req as { operation?: unknown }).operation)}'.`,
					}
			}
		} catch (e) {
			if (e instanceof CacheSyncResetError)
				return {
					version: 1,
					requestId: req.requestId,
					outcome: 'reset-required',
					message: e.message,
				}
			const msg = e instanceof Error ? e.message : String(e)
			const indeterminate =
				(e as { indeterminate?: boolean })?.indeterminate === true ||
				(e instanceof SheetsError && e.code === 'INDETERMINATE')
			const retryable =
				!indeterminate &&
				((e as { retryable?: boolean })?.retryable === true ||
					(e instanceof SheetsError && (e.code === 'QUOTA' || e.retryability === 'safe-retry')))
			const retryAfterMs =
				e instanceof SheetsError ? e.retryAfterMs : (e as { retryAfterMs?: number })?.retryAfterMs
			return {
				version: 1,
				requestId: req.requestId,
				outcome: 'error',
				message: msg,
				retryable: retryable === true,
				indeterminate,
				...(typeof retryAfterMs === 'number' ? { retryAfterMs } : {}),
			}
		}
	}
}

/** Host seam for provisioning companion sheets (script-editor setup). */
export interface SheetsCacheSheetProvisioner {
	ensureSheet(title: string, headers: readonly string[]): string
}

/** Companion column schemas (setup provisioning). */
export const SHEETS_CACHE_COMPANION_SCHEMAS: Readonly<Record<string, readonly string[]>> = {
	[SHEETS_CACHE_META_SHEET]: META_COLUMNS,
	[SHEETS_CACHE_OBSERVED_SHEET]: OBSERVED_COLUMNS,
	[SHEETS_CACHE_TOMBSTONES_SHEET]: TOMBSTONE_COLUMNS,
	[SHEETS_CACHE_RECEIPTS_SHEET]: RECEIPT_COLUMNS,
	[SHEETS_CACHE_BATCHES_SHEET]: BATCH_COLUMNS,
	[SHEETS_CACHE_SNAPSHOTS_SHEET]: SNAPSHOT_COLUMNS,
}

/** Provision all companion sheets idempotently (call once from the script editor). */
export function setupSheetsCacheSheets(provisioner: SheetsCacheSheetProvisioner): string[] {
	return SHEETS_CACHE_COMPANION_SHEETS.map((title) =>
		provisioner.ensureSheet(title, [...SHEETS_CACHE_COMPANION_SCHEMAS[title]])
	)
}

export type SheetsCacheSheetResolver = (spreadsheetId: string, title: string) => number
