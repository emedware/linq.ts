// Serializable store-cache synchronization contracts (optional entry).
// `@linq.ts/core/cache-sync` is never imported by the default bundle.

export type CacheSyncJson =
	| null
	| boolean
	| number
	| string
	| CacheSyncJson[]
	| { [key: string]: CacheSyncJson }
export type CacheSyncKey = string | number | boolean | readonly (string | number | boolean)[]
export function cacheSyncKeyToArray(key: CacheSyncKey): (string | number | boolean)[] {
	return Array.isArray(key) ? [...key] : [key as string | number | boolean]
}
export function cacheSyncKeyFromArray(parts: readonly (string | number | boolean)[]): CacheSyncKey {
	return parts.length === 1 ? (parts[0] as string | number | boolean) : [...parts]
}
export function cacheSyncKeyString(key: CacheSyncKey): string {
	return JSON.stringify(cacheSyncKeyToArray(key))
}
export function isCacheSyncKey(value: unknown): value is CacheSyncKey {
	const prim = (v: unknown): boolean =>
		(typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') &&
		(typeof v !== 'number' || Number.isFinite(v as number))
	return prim(value) || (Array.isArray(value) && value.length > 0 && value.every(prim))
}
export interface CacheSyncForeignKey {
	columns: readonly string[]
	referencesTable: string
	referencesColumns: readonly string[]
	deferrable?: boolean
}
export interface CacheSyncTableDescriptor {
	table: string
	keyColumns: readonly string[]
	generatedKeyColumn?: string
	foreignKeys?: readonly CacheSyncForeignKey[]
	fieldSerialization?: Record<string, 'json' | 'string' | 'number' | 'boolean'>
}
export interface CacheSyncStoreDescriptor {
	storeId: string
	schemaGeneration: string
	tables: readonly CacheSyncTableDescriptor[]
	supportsPagination?: boolean
}
export function validateCacheSyncDescriptor(d: CacheSyncStoreDescriptor): CacheSyncStoreDescriptor {
	if (d == null || typeof d !== 'object')
		throw new Error('cache-sync descriptor must be an object.')
	if (typeof d.storeId !== 'string' || !d.storeId)
		throw new Error('cache-sync descriptor.storeId must be a non-empty string.')
	if (typeof d.schemaGeneration !== 'string' || !d.schemaGeneration)
		throw new Error('cache-sync descriptor.schemaGeneration must be a non-empty string.')
	if (!Array.isArray(d.tables) || d.tables.length === 0)
		throw new Error('cache-sync descriptor.tables must be a non-empty array.')
	const seen = new Set<string>()
	for (const t of d.tables) {
		if (t == null || typeof t.table !== 'string' || !t.table)
			throw new Error('cache-sync table descriptor requires a table name.')
		if (seen.has(t.table)) throw new Error(`cache-sync descriptor repeats table '${t.table}'.`)
		seen.add(t.table)
		if (
			!Array.isArray(t.keyColumns) ||
			t.keyColumns.length === 0 ||
			t.keyColumns.some((c: string) => typeof c !== 'string' || !c)
		)
			throw new Error(`cache-sync table '${t.table}' requires non-empty string keyColumns.`)
		if (new Set(t.keyColumns).size !== t.keyColumns.length)
			throw new Error(`cache-sync table '${t.table}' repeats a key column.`)
		if (
			t.generatedKeyColumn !== undefined &&
			(t.keyColumns.length !== 1 || t.generatedKeyColumn !== t.keyColumns[0])
		)
			throw new Error(
				`cache-sync table '${t.table}': generatedKeyColumn must be the single key column.`
			)
		for (const fk of t.foreignKeys ?? []) {
			if (
				!Array.isArray(fk.columns) ||
				fk.columns.length === 0 ||
				!fk.referencesTable ||
				!Array.isArray(fk.referencesColumns) ||
				fk.referencesColumns.length !== fk.columns.length
			)
				throw new Error(`cache-sync table '${t.table}' has an invalid foreign-key declaration.`)
		}
	}
	return d
}
export function tableDescriptor(
	d: CacheSyncStoreDescriptor,
	table: string
): CacheSyncTableDescriptor {
	validateCacheSyncDescriptor(d)
	const t = d.tables.find((x) => x.table === table)
	if (!t) throw new Error(`cache-sync descriptor for store '${d.storeId}' has no table '${table}'.`)
	return t
}
export function keyOfRow(row: Record<string, unknown>, t: CacheSyncTableDescriptor): CacheSyncKey {
	const parts = t.keyColumns.map((c) => {
		const v = row[c]
		if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')
			throw new Error(`cache-sync row in '${t.table}' lacks a primitive key field '${c}'.`)
		if (typeof v === 'number' && !Number.isFinite(v))
			throw new Error(`cache-sync row in '${t.table}' has a non-finite key field '${c}'.`)
		return v
	})
	return parts.length === 1 ? parts[0] : parts
}
export function rowWithKey(
	key: CacheSyncKey,
	t: CacheSyncTableDescriptor
): Record<string, unknown> {
	const parts = cacheSyncKeyToArray(key)
	const out: Record<string, unknown> = {}
	t.keyColumns.forEach((c, i) => {
		out[c] = parts[i]
	})
	return out
}
export function cacheSyncValuesEqual(a: unknown, b: unknown, kind?: string): boolean {
	if (a === b) return true
	if (kind === 'string') return a != null && b != null && String(a) === String(b)
	if (kind === 'number') return a != null && b != null && Number(a) === Number(b)
	if (kind === 'boolean') return a != null && b != null && Boolean(a) === Boolean(b)
	return JSON.stringify(a) === JSON.stringify(b)
}
export function cacheSyncFieldsEqual(
	a: Record<string, unknown>,
	b: Record<string, unknown>,
	fields: readonly string[],
	t?: CacheSyncTableDescriptor
): boolean {
	return fields.every((f) => cacheSyncValuesEqual(a[f], b[f], t?.fieldSerialization?.[f]))
}
function b64urlEncode(s: string): string {
	const bytes = new TextEncoder().encode(s)
	let bin = ''
	for (const by of bytes) bin += String.fromCharCode(by)
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function b64urlDecode(s: string): string {
	const padded = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)
	const bin = atob(padded)
	const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
	return new TextDecoder().decode(bytes)
}
export interface CacheSyncCursorPayload {
	storeId: string
	schemaGeneration: string
	authGeneration: string
	retentionEpoch: number
	boundary: number
	snapshotToken?: string
	pageAfter?: number
}
export type CacheSyncCursor = string
export function encodeCacheSyncCursor(p: CacheSyncCursorPayload): CacheSyncCursor {
	if (
		!p.storeId ||
		!p.schemaGeneration ||
		!p.authGeneration ||
		!Number.isInteger(p.retentionEpoch) ||
		!Number.isInteger(p.boundary) ||
		p.boundary < 0
	)
		throw new Error('invalid cache-sync cursor payload.')
	return `cs1.${b64urlEncode(JSON.stringify(p))}`
}
export function decodeCacheSyncCursor(cursor: CacheSyncCursor): CacheSyncCursorPayload {
	if (typeof cursor !== 'string' || !cursor.startsWith('cs1.'))
		throw new Error('invalid cache-sync cursor: not a cs1 cursor.')
	let parsed: unknown
	try {
		parsed = JSON.parse(b64urlDecode(cursor.slice(4)))
	} catch {
		throw new Error('invalid cache-sync cursor: undecodable payload.')
	}
	if (parsed == null || typeof parsed !== 'object')
		throw new Error('invalid cache-sync cursor payload.')
	const p = parsed as CacheSyncCursorPayload
	if (
		typeof p.storeId !== 'string' ||
		typeof p.schemaGeneration !== 'string' ||
		typeof p.authGeneration !== 'string' ||
		!Number.isInteger(p.retentionEpoch) ||
		!Number.isInteger(p.boundary) ||
		p.boundary < 0
	)
		throw new Error('invalid cache-sync cursor payload.')
	return p
}
export function assertCursorFor(
	cursor: CacheSyncCursor,
	want: { storeId: string; schemaGeneration: string; authGeneration: string },
	what = 'cursor'
): CacheSyncCursorPayload {
	const p = decodeCacheSyncCursor(cursor)
	if (p.storeId !== want.storeId)
		throw new Error(`${what} is scoped to store '${p.storeId}', not '${want.storeId}'.`)
	if (p.schemaGeneration !== want.schemaGeneration)
		throw new Error(
			`${what} belongs to schema generation '${p.schemaGeneration}', not '${want.schemaGeneration}'.`
		)
	if (p.authGeneration !== want.authGeneration)
		throw new Error(`${what} belongs to a different authorization generation.`)
	return p
}
export interface CacheSyncChange<Row extends Record<string, unknown> = Record<string, unknown>> {
	table: string
	key: CacheSyncKey
	op: 'insert' | 'update' | 'delete'
	row?: Row
	fields?: readonly string[]
	creationRequestId?: string
	generation?: number
}
export interface CacheSyncConflict {
	table: string
	key: CacheSyncKey
	op: CacheSyncChange['op']
	remoteRow: Record<string, unknown> | null
	localRow: Record<string, unknown> | null
	reason:
		| 'remote-changed'
		| 'remote-deleted'
		| 'creation-request-reused'
		| 'expired-receipt'
		| 'constraint'
	message?: string
}
export interface CacheSyncRemoteChange<
	Row extends Record<string, unknown> = Record<string, unknown>,
> {
	table: string
	key: CacheSyncKey
	row: Row | null
	changedAt: number
}
export interface CacheSyncIdMapping {
	table: string
	temporaryKey: CacheSyncKey
	serverKey: CacheSyncKey
	creationRequestId?: string
	row?: Record<string, unknown>
	deleted?: boolean
}
export interface CacheSyncPullRequest {
	storeId: string
	table?: string
	cursor?: CacheSyncCursor | null
	pageCursor?: string
	pageSize?: number
}
export interface CacheSyncPullResult<
	Row extends Record<string, unknown> = Record<string, unknown>,
> {
	storeId: string
	snapshot: boolean
	rows: readonly { table: string; row: Row }[]
	deletedKeys: readonly { table: string; key: CacheSyncKey }[]
	changes?: readonly CacheSyncRemoteChange<Row>[]
	nextCursor: CacheSyncCursor
	pageCursor?: string
	schemaGeneration: string
}
export interface CacheSyncPushRequest<
	Row extends Record<string, unknown> = Record<string, unknown>,
> {
	storeId: string
	referenceCursor: CacheSyncCursor | null
	changes: readonly CacheSyncChange<Row>[]
	/**
	 * Stable whole-batch request identity for negotiated replay (optional,
	 * additive). Generated once when a durable submission is prepared and
	 * reused verbatim by every replay of that exact request; distinct from
	 * per-insert `creationRequestId`s. Endpoints without replay support
	 * ignore it (legacy behavior preserved).
	 */
	batchRequestId?: string
	/** Server-issued replay epoch the batchRequestId was prepared under. */
	replayEpoch?: number
	/** Server-issued opaque token for `replayEpoch` (see `cacheSyncReplayToken`). */
	replayToken?: string
}
/** Optional replay capability advertised by `describe` (additive; absent = legacy endpoint). */
export interface CacheSyncReplayCapability {
	supported: true
	/** Current issuance epoch; prepared durable requests carry it verbatim. */
	replayEpoch: number
	/** Opaque token binding a request to `replayEpoch`. */
	replayToken: string
	/** Retention epoch at issuance (same issuance domain as `replayEpoch`). */
	retentionEpoch: number
	/** Server retention message: receipts are kept for this many epochs (window check server-side). */
	windowEpochs?: number
}
export function cacheSyncReplayToken(epoch: number): string {
	if (!Number.isInteger(epoch) || epoch < 0)
		throw new Error('cache-sync replay epoch must be a non-negative integer.')
	return `rpe-${epoch}`
}
function stableStringify(v: unknown): string {
	if (v == null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
	if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
	const rec = v as Record<string, unknown>
	return `{${Object.keys(rec)
		.sort()
		.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`)
		.join(',')}}`
}
/**
 * Canonical fingerprint of a push request (store scope, reference cursor,
 * ordered changes). Replay endpoints bind a `batchRequestId` to this value:
 * the same ID with a different fingerprint is incompatible reuse.
 */
export const CACHE_SYNC_PROTOCOL_VERSION = 1
export function cacheSyncPushFingerprint(req: CacheSyncPushRequest): string {
	return stableStringify({
		operationKind: 'cache-push',
		protocolVersion: CACHE_SYNC_PROTOCOL_VERSION,
		storeId: req.storeId,
		referenceCursor: req.referenceCursor ?? null,
		changes: req.changes,
	})
}
export interface CacheSyncPushAccepted<
	Row extends Record<string, unknown> = Record<string, unknown>,
> {
	status: 'accepted'
	storeId: string
	nextCursor: CacheSyncCursor
	prePushChanges: readonly CacheSyncRemoteChange<Row>[]
	mappings: readonly CacheSyncIdMapping[]
	acceptedRows: readonly { table: string; key: CacheSyncKey; row: Row }[]
	affected: number
	noOps: readonly {
		table: string
		key: CacheSyncKey
		op: CacheSyncChange['op']
		reason: 'desired-state' | 'already-absent' | 'creation-retry'
	}[]
}
export interface CacheSyncPushRefused {
	status: 'refused'
	storeId: string
	conflicts: readonly CacheSyncConflict[]
	prePushChanges: readonly CacheSyncRemoteChange[]
}
export type CacheSyncPushResult<Row extends Record<string, unknown> = Record<string, unknown>> =
	| CacheSyncPushAccepted<Row>
	| CacheSyncPushRefused
/**
 * Consistency scope advertised by an endpoint (additive).
 * - `'store'`: the endpoint's guarantees cover the whole store, including
 *   writers outside the sync protocol (legacy default when omitted).
 * - `'participating-apps'`: exclusion covers only writers that participate
 *   in the endpoint's shared coordination authority (e.g. Sheets). External
 *   human edits are observed at scan time, never excluded. Browser caches
 *   must explicitly accept this scope (`allowParticipatingAppConsistency`)
 *   before pushing.
 */
export type CacheSyncConsistencyScope = 'store' | 'participating-apps'
/** Optional capability advertisement (additive; absent = legacy defaults). */
export interface CacheSyncCapabilities {
	pull?: boolean
	push?: boolean
	pagination?: boolean
}
export interface CacheSyncDescribeResult {
	storeId: string
	schemaGeneration: string
	cacheable: boolean
	tables: readonly (CacheSyncTableDescriptor & { installed?: boolean })[]
	retention?: CacheSyncRetentionPolicy
	authGeneration: string
	/** Optional stable-request replay handshake (see `CacheSyncReplayCapability`). */
	replay?: CacheSyncReplayCapability
	/** Advertised consistency scope; omitted = `'store'` (legacy contract). */
	consistencyScope?: CacheSyncConsistencyScope
	/** Advertised pull/push/pagination capabilities; omitted = legacy defaults (all supported). */
	capabilities?: CacheSyncCapabilities
}
export interface CacheSyncRetentionPolicy {
	retainOps?: number
	retainCreationReceiptsMs?: number
	retentionEpoch: number
	oldestCursorBoundary: number
}
export interface CacheSyncTransport {
	describe(storeId: string): Promise<CacheSyncDescribeResult>
	pull(req: CacheSyncPullRequest): Promise<CacheSyncPullResult>
	push(req: CacheSyncPushRequest): Promise<CacheSyncPushResult>
}
export class CacheSyncResetError extends Error {
	readonly code = 'CACHE_SYNC_RESET'
	constructor(message: string) {
		super(message)
		this.name = 'CacheSyncResetError'
	}
}
export class CacheSyncProtocolError extends Error {
	readonly code = 'CACHE_SYNC_PROTOCOL'
	constructor(message: string) {
		super(message)
		this.name = 'CacheSyncProtocolError'
	}
}
function isRecord(v: unknown): v is Record<string, unknown> {
	return v != null && typeof v === 'object' && !Array.isArray(v)
}
export function validateCacheSyncPullResult(v: unknown): asserts v is CacheSyncPullResult {
	if (
		!isRecord(v) ||
		typeof v.storeId !== 'string' ||
		typeof v.nextCursor !== 'string' ||
		!Array.isArray(v.rows) ||
		!Array.isArray(v.deletedKeys)
	)
		throw new CacheSyncProtocolError('invalid pull result.')
	decodeCacheSyncCursor(v.nextCursor)
}
export function validateCacheSyncPushResult(v: unknown): asserts v is CacheSyncPushResult {
	if (!isRecord(v) || (v.status !== 'accepted' && v.status !== 'refused'))
		throw new CacheSyncProtocolError('invalid push result.')
	if (v.status === 'accepted') {
		if (
			typeof v.nextCursor !== 'string' ||
			!Array.isArray(v.mappings) ||
			!Array.isArray(v.acceptedRows)
		)
			throw new CacheSyncProtocolError('invalid accepted push result.')
		decodeCacheSyncCursor(v.nextCursor)
	} else if (!Array.isArray(v.conflicts))
		throw new CacheSyncProtocolError('invalid refused push result.')
}
export function validateCacheSyncPushRequest(v: unknown): asserts v is CacheSyncPushRequest {
	if (!isRecord(v) || typeof v.storeId !== 'string' || !Array.isArray(v.changes))
		throw new CacheSyncProtocolError('invalid push request.')
	if (v.referenceCursor != null) decodeCacheSyncCursor(v.referenceCursor as string)
	// Additive replay fields (add-durable-client-batches): when present they
	// must be well-formed; absence is the legacy request shape.
	if (v.batchRequestId !== undefined && (typeof v.batchRequestId !== 'string' || !v.batchRequestId))
		throw new CacheSyncProtocolError(
			'invalid push request: batchRequestId must be a non-empty string.'
		)
	if (
		v.replayEpoch !== undefined &&
		(typeof v.replayEpoch !== 'number' || !Number.isInteger(v.replayEpoch) || v.replayEpoch < 0)
	)
		throw new CacheSyncProtocolError(
			'invalid push request: replayEpoch must be a non-negative integer.'
		)
	if (v.replayToken !== undefined && typeof v.replayToken !== 'string')
		throw new CacheSyncProtocolError('invalid push request: replayToken must be a string.')
	if (v.batchRequestId !== undefined && v.replayEpoch === undefined)
		throw new CacheSyncProtocolError(
			'invalid push request: a batchRequestId requires a replayEpoch.'
		)
	for (const c of v.changes as CacheSyncChange[]) {
		if (
			!c ||
			typeof c.table !== 'string' ||
			!isCacheSyncKey(c.key) ||
			!['insert', 'update', 'delete'].includes(c.op)
		)
			throw new CacheSyncProtocolError('invalid change in push request.')
		if (c.op !== 'delete' && !isRecord(c.row))
			throw new CacheSyncProtocolError('push change requires a row.')
	}
}
export function orderCacheSyncChanges(
	changes: readonly CacheSyncChange[],
	d: CacheSyncStoreDescriptor
): CacheSyncChange[] {
	validateCacheSyncDescriptor(d)
	const byTable = new Map(d.tables.map((t) => [t.table, t]))
	const fkEdges = (table: string): string[] =>
		(byTable.get(table)?.foreignKeys ?? []).map((f) => f.referencesTable)
	const cyclic = (): boolean => {
		const state = new Map<string, number>()
		const visit = (n: string): boolean => {
			if (state.get(n) === 2) return false
			if (state.get(n) === 1) return true
			state.set(n, 1)
			for (const m of fkEdges(n)) if (byTable.has(m) && visit(m)) return true
			state.set(n, 2)
			return false
		}
		return [...byTable.keys()].some(visit)
	}
	if (cyclic()) {
		const allDeferrable = d.tables.every((t) => (t.foreignKeys ?? []).every((f) => f.deferrable))
		if (!allDeferrable)
			throw new Error(
				'cache-sync foreign-key cycle without deferrable constraints: batch rejected before mutation.'
			)
		return [...changes]
	}
	const rank = new Map<string, number>()
	const visit = (n: string, seen: Set<string>): number => {
		if (rank.has(n)) return rank.get(n) as number
		if (seen.has(n)) return 0
		seen.add(n)
		let r = 0
		for (const m of fkEdges(n)) if (byTable.has(m) && m !== n) r = Math.max(r, visit(m, seen) + 1)
		rank.set(n, r)
		return r
	}
	for (const t of d.tables) visit(t.table, new Set())
	const inserts = changes.filter((c) => c.op !== 'delete')
	const deletes = changes.filter((c) => c.op === 'delete')
	inserts.sort((a, b) => (rank.get(a.table) ?? 0) - (rank.get(b.table) ?? 0))
	deletes.sort((a, b) => (rank.get(b.table) ?? 0) - (rank.get(a.table) ?? 0))
	return [...inserts, ...deletes]
}
export function remapCacheSyncKeys<T extends Record<string, unknown>>(
	row: T,
	mappings: readonly CacheSyncIdMapping[],
	d: CacheSyncStoreDescriptor,
	table: string
): T {
	const out = { ...row } as Record<string, unknown>
	const temp = new Map<string, CacheSyncKey>()
	for (const m of mappings)
		temp.set(`${m.table} ${cacheSyncKeyString(m.temporaryKey)}`, m.serverKey)
	const t = tableDescriptor(d, table)
	for (const col of t.keyColumns) {
		const v = out[col]
		if (typeof v === 'number' || typeof v === 'string') {
			const hit = temp.get(`${table} ${cacheSyncKeyString(v as CacheSyncKey)}`)
			if (hit !== undefined) out[col] = cacheSyncKeyToArray(hit)[0]
		}
	}
	for (const fk of t.foreignKeys ?? []) {
		if (fk.columns.length !== 1) continue
		const col = fk.columns[0] as string
		const v = out[col]
		if (typeof v === 'number' || typeof v === 'string') {
			const hit = temp.get(`${fk.referencesTable} ${cacheSyncKeyString(v as CacheSyncKey)}`)
			if (hit !== undefined) out[col] = cacheSyncKeyToArray(hit)[0]
		}
	}
	return out as T
}
/** Stable whole-batch request ID for durable submissions (replay-safe retries). */
export function newBatchRequestId(): string {
	return newCreationRequestId().replace(/^cr-/, 'br-')
}
export function newCreationRequestId(): string {
	const c = (globalThis as { crypto?: Crypto }).crypto
	if (c && typeof c.randomUUID === 'function') return c.randomUUID()
	return `cr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}
