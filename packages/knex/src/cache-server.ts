import type {
	CacheSyncChange,
	CacheSyncConflict,
	CacheSyncCursorPayload,
	CacheSyncIdMapping,
	CacheSyncKey,
	CacheSyncPullRequest,
	CacheSyncPullResult,
	CacheSyncPushRequest,
	CacheSyncPushResult,
	CacheSyncRemoteChange,
	CacheSyncRetentionPolicy,
	CacheSyncStoreDescriptor,
	CacheSyncTransport,
} from '@linq.ts/core/cache-sync'
import {
	assertCursorFor,
	CacheSyncProtocolError,
	CacheSyncResetError,
	cacheSyncFieldsEqual,
	cacheSyncKeyString,
	cacheSyncKeyToArray,
	cacheSyncPushFingerprint,
	decodeCacheSyncCursor,
	encodeCacheSyncCursor,
	orderCacheSyncChanges,
	remapCacheSyncKeys,
	tableDescriptor,
	validateCacheSyncPushRequest,
} from '@linq.ts/core/cache-sync'
import type { Knex } from 'knex'
import {
	CACHE_BATCH_RECEIPT_TABLE,
	CACHE_CLOCK_TABLE,
	CACHE_RECEIPT_TABLE,
	CACHE_STORE_TABLE,
	type CacheSetupOptions,
	describeCacheStore,
	metaTable,
	resolveAuth,
} from './cache-setup'

export interface CacheServerOptions extends Omit<CacheSetupOptions, 'namespace'> {
	/** Authenticated namespace for creation receipts (host supplies per request principal). */
	namespace?: string | ((req: unknown) => string)
	retention?: { retainOps?: number; retainCreationReceiptsMs?: number; retainReplayEpochs?: number }
	/** Authorize a request: return false to reject with a protocol error. */
	authorize?: (op: 'describe' | 'pull' | 'push', storeId: string) => boolean | Promise<boolean>
}
function nsOf(o: CacheServerOptions): string {
	return typeof o.namespace === 'function'
		? (o.namespace as (r: unknown) => string)(undefined)
		: (o.namespace ?? 'default')
}
function fingerprint(row: Record<string, unknown>, fields?: readonly string[]): string {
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
export class KnexCacheServer implements CacheSyncTransport {
	constructor(
		private readonly knex: Knex,
		private readonly descriptor: CacheSyncStoreDescriptor,
		private readonly options: CacheServerOptions = {}
	) {}
	private async authorize(op: 'describe' | 'pull' | 'push'): Promise<void> {
		if (this.options.authorize && !(await this.options.authorize(op, this.descriptor.storeId)))
			throw new Error(`cache-sync ${op} rejected by host authorization.`)
	}
	private async storeRow(trx: Knex.Transaction): Promise<{
		retention_epoch: number
		oldest_boundary: number
		schema_generation: string
		replay_epoch?: number
	}> {
		const row = (await trx(CACHE_STORE_TABLE).where('store_id', this.descriptor.storeId).first()) as
			| {
					retention_epoch: number
					oldest_boundary: number
					schema_generation: string
					replay_epoch?: number
			  }
			| undefined
		if (!row)
			throw new Error(
				`cache-sync store '${this.descriptor.storeId}' is not installed; run setupCacheTracking first.`
			)
		return row
	}
	private cursorPayload(
		boundary: number,
		extra?: Partial<CacheSyncCursorPayload>
	): CacheSyncCursorPayload {
		return {
			storeId: this.descriptor.storeId,
			schemaGeneration: this.descriptor.schemaGeneration,
			authGeneration: resolveAuth({ authGeneration: this.options.authGeneration }),
			retentionEpoch: extra?.retentionEpoch ?? 0,
			boundary,
			...extra,
		}
	}
	async describe(storeId: string) {
		if (storeId !== this.descriptor.storeId)
			throw new Error(`cache-sync store '${storeId}' is not served by this adapter.`)
		await this.authorize('describe')
		return describeCacheStore(this.knex, this.descriptor, {
			authGeneration: this.options.authGeneration,
			namespace: typeof this.options.namespace === 'string' ? this.options.namespace : undefined,
			replayWindowEpochs: this.options.retention?.retainReplayEpochs ?? 1,
		})
	}
	private async lockClock(trx: Knex.Transaction): Promise<number> {
		const dialect = String(
			(trx as unknown as { client?: { dialect?: string } }).client?.dialect ??
				(this.knex as unknown as { client?: { dialect?: string } }).client?.dialect ??
				''
		).toLowerCase()
		if (dialect.includes('pg') || dialect.includes('postgres')) {
			await trx.raw(`SELECT 1 FROM ${CACHE_CLOCK_TABLE} WHERE store_id = ? FOR UPDATE`, [
				this.descriptor.storeId,
			])
		}
		const row = (await trx(CACHE_CLOCK_TABLE).where('store_id', this.descriptor.storeId).first()) as
			| { seq: number }
			| undefined
		if (!row)
			throw new Error(
				`cache-sync clock for store '${this.descriptor.storeId}' is missing; run setupCacheTracking first.`
			)
		return Number(row.seq)
	}
	private checkBoundary(
		payload: CacheSyncCursorPayload,
		store: { retention_epoch: number; oldest_boundary: number }
	): void {
		// Retention: a cursor stays valid while its boundary is at or above the
		// retained floor — maintenance that reclaims nothing (or only history at
		// or below the floor) does not invalidate it. Expiry is boundary-decided.
		if (payload.boundary < Number(store.oldest_boundary))
			throw new CacheSyncResetError(
				`cache-sync cursor expired (boundary ${payload.boundary} < oldest retained ${store.oldest_boundary}); a full re-download is required.`
			)
	}
	/** Remote changes strictly after `boundary`, up to `limit` (all tables), newest-wins per key. */
	private async changesSince(
		trx: Knex.Transaction,
		boundary: number,
		limit?: number
	): Promise<CacheSyncRemoteChange[]> {
		const out: CacheSyncRemoteChange[] = []
		for (const t of this.descriptor.tables) {
			const meta = metaTable(t.table)
			const q = trx(meta).where('seq', '>', boundary).orderBy('seq', 'asc')
			if (limit) q.limit(limit)
			const rows = (await q) as Record<string, unknown>[]
			for (const r of rows) {
				const deleted =
					r.deleted === true || r.deleted === 1 || r.deleted === '1' || r.deleted === 't'
				const keyParts = t.keyColumns.map((c) => r[c]) as (string | number | boolean)[]
				const key: CacheSyncKey =
					keyParts.length === 1 ? (keyParts[0] as string | number | boolean) : keyParts
				if (deleted) {
					out.push({ table: t.table, key, row: null, changedAt: Number(r.seq) })
					continue
				}
				const found = (await trx(t.table)
					.where(Object.fromEntries(t.keyColumns.map((c) => [c, r[c]])))
					.first()) as Record<string, unknown> | undefined
				if (!found) {
					out.push({ table: t.table, key, row: null, changedAt: Number(r.seq) })
					continue
				}
				out.push({ table: t.table, key, row: found, changedAt: Number(r.seq) })
			}
		}
		out.sort((a, b) => a.changedAt - b.changedAt)
		// Newest-wins per identity.
		const byKey = new Map<string, CacheSyncRemoteChange>()
		for (const c of out) byKey.set(`${c.table} ${cacheSyncKeyString(c.key)}`, c)
		return [...byKey.values()].sort((a, b) => a.changedAt - b.changedAt)
	}
	async pull(req: CacheSyncPullRequest): Promise<CacheSyncPullResult> {
		if (req.storeId !== this.descriptor.storeId)
			throw new Error(`cache-sync store '${req.storeId}' is not served by this adapter.`)
		await this.authorize('pull')
		const want = {
			storeId: this.descriptor.storeId,
			schemaGeneration: this.descriptor.schemaGeneration,
			authGeneration: resolveAuth({ authGeneration: this.options.authGeneration }),
		}
		return this.knex.transaction(async (trx) => {
			const store = await this.storeRow(trx)
			const boundaryNow = await this.lockClock(trx)
			if (req.cursor == null || req.pageCursor != null) {
				const size = req.pageSize ?? (req.pageCursor != null ? 500 : 0)
				if (size > 0) {
					// Paginated bootstrap: one snapshot boundary, global seq order.
					// Every page scans companion metadata with seq in (pageAfter,
					// snapshotBoundary]; pageAfter advances only to the last seq
					// actually taken, so no live row is ever skipped between pages.
					let snapshotBoundary = boundaryNow
					let after = 0
					let token = `snap-${boundaryNow}`
					if (req.pageCursor != null) {
						const page = decodeCacheSyncCursor(req.pageCursor)
						assertCursorFor(req.pageCursor, want, 'page cursor')
						this.checkBoundary(page, store)
						snapshotBoundary = page.boundary
						after = page.pageAfter ?? 0
						token = page.snapshotToken ?? token
					}
					const notDeleted = (q: Knex.QueryBuilder): Knex.QueryBuilder =>
						q.where('deleted', false as never).orWhere('deleted', 0 as never)
					const candidates: { seq: number; table: string; meta: Record<string, unknown> }[] = []
					for (const t of this.descriptor.tables) {
						if (req.table && t.table !== req.table) continue
						const mrows = (await trx(metaTable(t.table))
							.where('seq', '>', after)
							.where('seq', '<=', snapshotBoundary)
							.where(notDeleted)
							.orderBy('seq', 'asc')
							.limit(size)) as Record<string, unknown>[]
						for (const r of mrows) candidates.push({ seq: Number(r.seq), table: t.table, meta: r })
					}
					candidates.sort((x, y) => x.seq - y.seq)
					const taken = candidates.slice(0, size)
					const rows: CacheSyncPullResult['rows'][number][] = []
					let lastSeq = after
					for (const cand of taken) {
						const t = tableDescriptor(this.descriptor, cand.table)
						const found = (await trx(cand.table)
							.where(Object.fromEntries(t.keyColumns.map((c) => [c, cand.meta[c]])))
							.first()) as Record<string, unknown> | undefined
						// Advance past every taken seq, even for rows deleted after
						// the snapshot (their tombstone arrives incrementally).
						lastSeq = Math.max(lastSeq, cand.seq)
						if (found) rows.push({ table: cand.table, row: found })
					}
					let more = candidates.length > size
					if (!more)
						for (const t of this.descriptor.tables) {
							if (req.table && t.table !== req.table) continue
							const probe = (await trx(metaTable(t.table))
								.where('seq', '>', lastSeq)
								.where('seq', '<=', snapshotBoundary)
								.where(notDeleted)
								.limit(1)) as unknown[]
							if (probe.length > 0) {
								more = true
								break
							}
						}
					const payload = this.cursorPayload(snapshotBoundary, {
						retentionEpoch: Number(store.retention_epoch),
						snapshotToken: token,
						pageAfter: lastSeq,
					})
					return {
						storeId: this.descriptor.storeId,
						snapshot: true,
						rows,
						deletedKeys: [],
						nextCursor: encodeCacheSyncCursor(payload),
						pageCursor: more ? encodeCacheSyncCursor(payload) : undefined,
						schemaGeneration: this.descriptor.schemaGeneration,
					}
				}
			}
			if (req.cursor == null) {
				const rows: CacheSyncPullResult['rows'][number][] = []
				for (const t of this.descriptor.tables) {
					if (req.table && t.table !== req.table) continue
					for (const r of (await trx(t.table).select('*')) as Record<string, unknown>[])
						rows.push({ table: t.table, row: r })
				}
				return {
					storeId: this.descriptor.storeId,
					snapshot: true,
					rows,
					deletedKeys: [],
					nextCursor: encodeCacheSyncCursor(
						this.cursorPayload(boundaryNow, { retentionEpoch: Number(store.retention_epoch) })
					),
					schemaGeneration: this.descriptor.schemaGeneration,
				}
			}
			const payload = assertCursorFor(req.cursor, want)
			this.checkBoundary(payload, store)
			const changes = await this.changesSince(trx, payload.boundary)
			const rows = changes
				.filter((c) => c.row)
				.map((c) => ({ table: c.table, row: c.row as Record<string, unknown> }))
			const deletedKeys = changes.filter((c) => !c.row).map((c) => ({ table: c.table, key: c.key }))
			return {
				storeId: this.descriptor.storeId,
				snapshot: false,
				rows,
				deletedKeys,
				changes,
				nextCursor: encodeCacheSyncCursor(
					this.cursorPayload(boundaryNow, { retentionEpoch: Number(store.retention_epoch) })
				),
				schemaGeneration: this.descriptor.schemaGeneration,
			}
		})
	}
	async push(req: CacheSyncPushRequest): Promise<CacheSyncPushResult> {
		if (req.storeId !== this.descriptor.storeId)
			throw new Error(`cache-sync store '${req.storeId}' is not served by this adapter.`)
		await this.authorize('push')
		validateCacheSyncPushRequest(req)
		const want = {
			storeId: this.descriptor.storeId,
			schemaGeneration: this.descriptor.schemaGeneration,
			authGeneration: resolveAuth({ authGeneration: this.options.authGeneration }),
		}
		const ns = nsOf(this.options)
		const batchFp = req.batchRequestId ? cacheSyncPushFingerprint(req) : null
		try {
			return await this.knex.transaction(async (trx) => {
				const store = await this.storeRow(trx)
				await this.lockClock(trx)
				// Replay handshake (before cursor freshness: the original cursor
				// may have aged while the receipt is still valid).
				if (req.batchRequestId) {
					const epochNow = Number(store.replay_epoch ?? 0)
					const windowEpochs = this.options.retention?.retainReplayEpochs ?? 1
					// F4: token must match the epoch it claims (when_epochs carried).
					if (
						req.replayToken !== undefined &&
						req.replayEpoch !== undefined &&
						req.replayToken !== `rpe-${req.replayEpoch}`
					)
						throw new CacheSyncProtocolError(
							`cache-sync replay token '${req.replayToken}' does not match replay epoch ${req.replayEpoch}.`
						)
					if (req.replayEpoch !== undefined && req.replayEpoch < epochNow - windowEpochs + 1)
						throw new CacheSyncProtocolError(
							`cache-sync replay expired: request epoch ${req.replayEpoch} predates current issuance epoch ${epochNow}; explicit reconciliation required (never re-executed).`
						)
					await this.ensureBatchReceipts(trx)
					const existing = (await trx(CACHE_BATCH_RECEIPT_TABLE)
						.where({
							namespace: ns,
							store_id: this.descriptor.storeId,
							batch_request_id: req.batchRequestId,
						})
						.first()) as Record<string, unknown> | undefined
					if (existing) {
						if (String(existing.fingerprint) !== batchFp)
							throw new CacheSyncProtocolError(
								`cache-sync batchRequestId '${req.batchRequestId}' was already used with a different payload (incompatible reuse).`
							)
						if (String(existing.schema_generation) !== this.descriptor.schemaGeneration)
							throw new CacheSyncProtocolError(
								`cache-sync batchRequestId '${req.batchRequestId}' belongs to schema generation '${String(existing.schema_generation)}'.`
							)
						return JSON.parse(String(existing.result_json)) as CacheSyncPushResult
					}
				}
				let refBoundary = 0
				if (req.referenceCursor != null) {
					const p = assertCursorFor(req.referenceCursor, want, 'reference cursor')
					this.checkBoundary(p, store)
					refBoundary = p.boundary
				}
				const prePushChanges = await this.changesSince(trx, refBoundary)
				const changedKeys = new Set(
					prePushChanges.map((c) => `${c.table} ${cacheSyncKeyString(c.key)}`)
				)
				const ordered = orderCacheSyncChanges(req.changes, this.descriptor)
				const conflicts: CacheSyncConflict[] = []
				const mappings: CacheSyncIdMapping[] = []
				const acceptedRows: { table: string; key: CacheSyncKey; row: Record<string, unknown> }[] =
					[]
				const noOps: {
					table: string
					key: CacheSyncKey
					op: CacheSyncChange['op']
					reason: 'desired-state' | 'already-absent' | 'creation-retry'
				}[] = []
				let affected = 0
				const retryKeys = new Set<string>()
				for (const c of ordered) {
					if (c.op !== 'insert' || !c.creationRequestId) continue
					const t = tableDescriptor(this.descriptor, c.table)
					if (!t.generatedKeyColumn) continue
					const receipt = (await trx(CACHE_RECEIPT_TABLE)
						.where({ namespace: ns, table_name: c.table, creation_request_id: c.creationRequestId })
						.first()) as Record<string, unknown> | undefined
					if (!receipt) continue
					if (
						String(receipt.fingerprint) !== fingerprint(c.row as Record<string, unknown>, c.fields)
					) {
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
					const serverKey = JSON.parse(String(receipt.server_key_json)) as CacheSyncKey
					const remoteRow = (await trx(c.table)
						.where(
							Object.fromEntries(
								t.keyColumns.map((col, i) => [col, cacheSyncKeyToArray(serverKey)[i]])
							)
						)
						.first()) as Record<string, unknown> | undefined
					mappings.push({
						table: c.table,
						temporaryKey: c.key,
						serverKey,
						creationRequestId: c.creationRequestId,
						row: remoteRow,
						deleted: !remoteRow,
					})
					noOps.push({ table: c.table, key: c.key, op: c.op, reason: 'creation-retry' })
					retryKeys.add(`${c.table} ${cacheSyncKeyString(c.key)}`)
				}
				if (conflicts.length > 0)
					throw refusedError(conflicts.sort(stableConflictOrder), prePushChanges)
				const remappedByTemp = new Map<string, CacheSyncKey>()
				for (const m of mappings)
					remappedByTemp.set(`${m.table} ${cacheSyncKeyString(m.temporaryKey)}`, m.serverKey)
				const resolveKey = (table: string, key: CacheSyncKey): CacheSyncKey =>
					remappedByTemp.get(`${table} ${cacheSyncKeyString(key)}`) ?? key
				for (const change of ordered) {
					const tag = `${change.table} ${cacheSyncKeyString(change.key)}`
					if (retryKeys.has(tag)) continue
					const t = tableDescriptor(this.descriptor, change.table)
					if (change.op === 'insert') {
						const kv = cacheSyncKeyToArray(change.key)
						const exists = t.generatedKeyColumn
							? undefined
							: ((await trx(change.table)
									.where(Object.fromEntries(t.keyColumns.map((c, i) => [c, kv[i]])))
									.first()) as Record<string, unknown> | undefined)
						if (exists) {
							const fields = Object.keys(change.row ?? {})
							if (!cacheSyncFieldsEqual(exists, change.row as Record<string, unknown>, fields, t)) {
								conflicts.push({
									table: change.table,
									key: change.key,
									op: change.op,
									remoteRow: exists,
									localRow: (change.row ?? null) as Record<string, unknown> | null,
									reason: 'remote-changed',
								})
								continue
							}
							noOps.push({
								table: change.table,
								key: change.key,
								op: change.op,
								reason: 'desired-state',
							})
							acceptedRows.push({ table: change.table, key: change.key, row: exists })
							continue
						}
						const rowIn = remapCacheSyncKeys(
							{ ...(change.row as Record<string, unknown>) },
							mappings,
							this.descriptor,
							change.table
						)
						if (t.generatedKeyColumn) delete rowIn[t.generatedKeyColumn]
						let insertedKey: string | number | boolean | null = null
						if (t.generatedKeyColumn) {
							const ret = (await trx(change.table)
								.insert(rowIn)
								.returning(t.generatedKeyColumn)) as unknown
							const first = Array.isArray(ret) ? ret[0] : ret
							const v = (first as Record<string, unknown>)?.[t.generatedKeyColumn] ?? first
							insertedKey = (
								typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : null
							) as string | number | boolean | null
							if (insertedKey == null) {
								const last = (await trx(change.table)
									.max(`${t.generatedKeyColumn} as mx`)
									.first()) as { mx: unknown }
								insertedKey = last?.mx as string | number | boolean
							}
						} else {
							await trx(change.table).insert(rowIn)
						}
						const canonKey = insertedKey ?? change.key
						const canonical = (await trx(change.table)
							.where(
								Object.fromEntries(
									t.keyColumns.map((c, i) => [
										c,
										c === t.generatedKeyColumn ? insertedKey : cacheSyncKeyToArray(change.key)[i],
									])
								)
							)
							.first()) as Record<string, unknown>
						affected++
						acceptedRows.push({ table: change.table, key: canonKey, row: canonical })
						if (t.generatedKeyColumn && insertedKey != null) {
							mappings.push({
								table: change.table,
								temporaryKey: change.key,
								serverKey: insertedKey,
								creationRequestId: change.creationRequestId,
								row: canonical,
							})
							remappedByTemp.set(tag, insertedKey)
							if (change.creationRequestId) {
								await trx(CACHE_RECEIPT_TABLE).insert({
									namespace: ns,
									table_name: change.table,
									creation_request_id: change.creationRequestId,
									server_key_json: JSON.stringify(insertedKey),
									fingerprint: fingerprint(change.row as Record<string, unknown>, change.fields),
									seq: 0,
								})
								await trx(metaTable(change.table))
									.where(t.generatedKeyColumn, insertedKey as never)
									.update({
										creation_request_id: change.creationRequestId,
										namespace: ns,
										fingerprint: fingerprint(change.row as Record<string, unknown>, change.fields),
									})
							}
						}
						continue
					}
					const srvKey = resolveKey(change.table, change.key)
					const kv = cacheSyncKeyToArray(srvKey)
					const where = Object.fromEntries(t.keyColumns.map((c, i) => [c, kv[i]]))
					const remote = (await trx(change.table).where(where).first()) as
						| Record<string, unknown>
						| undefined
					const remotelyChanged =
						changedKeys.has(tag) || changedKeys.has(`${change.table} ${cacheSyncKeyString(srvKey)}`)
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
								remoteRow: remote,
								localRow: null,
								reason: 'remote-changed',
							})
							continue
						}
						await trx(change.table).where(where).delete()
						affected++
						if (t.generatedKeyColumn && change.creationRequestId)
							await trx(CACHE_RECEIPT_TABLE)
								.where({
									namespace: ns,
									table_name: change.table,
									creation_request_id: change.creationRequestId,
								})
								.update({ deleted_at_seq: 1 })
						continue
					}
					if (remotelyChanged) {
						const fields = change.fields ?? Object.keys(change.row ?? {})
						if (!remote)
							conflicts.push({
								table: change.table,
								key: change.key,
								op: 'update',
								remoteRow: null,
								localRow: (change.row ?? null) as Record<string, unknown> | null,
								reason: 'remote-deleted',
							})
						else if (
							!cacheSyncFieldsEqual(remote, change.row as Record<string, unknown>, fields, t)
						)
							conflicts.push({
								table: change.table,
								key: change.key,
								op: 'update',
								remoteRow: remote,
								localRow: (change.row ?? null) as Record<string, unknown> | null,
								reason: 'remote-changed',
							})
						else {
							noOps.push({
								table: change.table,
								key: change.key,
								op: 'update',
								reason: 'desired-state',
							})
							acceptedRows.push({ table: change.table, key: srvKey, row: remote })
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
					await trx(change.table).where(where).update(patch)
					const canonical = (await trx(change.table).where(where).first()) as Record<
						string,
						unknown
					>
					affected++
					acceptedRows.push({ table: change.table, key: srvKey, row: canonical })
				}
				if (conflicts.length > 0)
					throw refusedError(conflicts.sort(stableConflictOrder), prePushChanges)
				const endBoundary = await this.lockClock(trx)
				const acceptedResult = {
					status: 'accepted',
					storeId: this.descriptor.storeId,
					nextCursor: encodeCacheSyncCursor(
						this.cursorPayload(endBoundary, { retentionEpoch: Number(store.retention_epoch) })
					),
					prePushChanges,
					mappings,
					acceptedRows,
					affected,
					noOps,
				} as CacheSyncPushResult
				if (req.batchRequestId && batchFp) {
					if (new TextEncoder().encode(JSON.stringify(acceptedResult)).byteLength > 1_048_576)
						throw new CacheSyncProtocolError(
							'cache-sync push result exceeds replay receipt size bound (1 MiB).'
						)
					await this.ensureBatchReceipts(trx)
					await trx(CACHE_BATCH_RECEIPT_TABLE).insert({
						namespace: ns,
						store_id: this.descriptor.storeId,
						batch_request_id: req.batchRequestId,
						schema_generation: this.descriptor.schemaGeneration,
						fingerprint: batchFp,
						replay_epoch: Number(store.replay_epoch ?? 0),
						result_json: JSON.stringify(acceptedResult),
						created_seq: endBoundary,
					})
				}
				return acceptedResult
			})
		} catch (e) {
			const err = e as Error & {
				conflicts?: CacheSyncConflict[]
				prePushChanges?: CacheSyncRemoteChange[]
			}
			if (err?.message === '__cache_push_refused__' && err.conflicts) {
				const refused = {
					status: 'refused',
					storeId: this.descriptor.storeId,
					conflicts: err.conflicts,
					prePushChanges: err.prePushChanges ?? [],
				} as CacheSyncPushResult
				if (req.batchRequestId && batchFp) {
					// Terminal refusals are recorded too: same ID later returns this
					// refusal verbatim; a revised submission needs a new ID.
					await this.knex.transaction(async (trx) => {
						const store = await this.storeRow(trx)
						await this.ensureBatchReceipts(trx)
						await trx(CACHE_BATCH_RECEIPT_TABLE)
							.insert({
								namespace: ns,
								store_id: this.descriptor.storeId,
								batch_request_id: req.batchRequestId as string,
								schema_generation: this.descriptor.schemaGeneration,
								fingerprint: batchFp,
								replay_epoch: Number(store.replay_epoch ?? 0),
								result_json: JSON.stringify(refused),
								created_seq: 0,
							})
							.catch(() => undefined) // concurrent identical refusal already recorded
					})
				}
				return refused
			}
			throw e
		}
	}
	private async ensureBatchReceipts(trx: Knex.Transaction): Promise<void> {
		// Lazily install for stores set up before replay support existed.
		const dialect = String(
			(trx as unknown as { client?: { dialect?: string } }).client?.dialect ??
				(this.knex as unknown as { client?: { dialect?: string } }).client?.dialect ??
				''
		).toLowerCase()
		const tt = dialect.includes('pg') || dialect.includes('postgres') ? 'text' : 'TEXT'
		await trx.raw(
			`CREATE TABLE IF NOT EXISTS ${CACHE_BATCH_RECEIPT_TABLE} (namespace ${tt} NOT NULL, store_id ${tt} NOT NULL, batch_request_id ${tt} NOT NULL, schema_generation ${tt} NOT NULL, fingerprint ${tt} NOT NULL, replay_epoch bigint NOT NULL, result_json ${tt} NOT NULL, created_seq bigint NOT NULL DEFAULT 0, PRIMARY KEY (namespace, store_id, batch_request_id))`
		)
	}
	async maintain(
		retention: CacheSyncRetentionPolicy & { retainOps?: number; retainReplayEpochs?: number }
	): Promise<CacheSyncRetentionPolicy> {
		return this.knex.transaction(async (trx) => {
			const store = await this.storeRow(trx)
			const boundary = await this.lockClock(trx)
			const retainOps = retention.retainOps ?? this.options.retention?.retainOps ?? 100000
			const floor = Math.max(Number(store.oldest_boundary), boundary - retainOps)
			for (const t of this.descriptor.tables) {
				const meta = metaTable(t.table)
				const rows = (await trx(meta).where('seq', '<=', floor)) as Record<string, unknown>[]
				for (const r of rows) {
					if (!(r.deleted === true || r.deleted === 1 || r.deleted === '1')) continue
					await trx(meta)
						.where(Object.fromEntries(t.keyColumns.map((c) => [c, r[c]])))
						.delete()
					if (r.creation_request_id)
						await trx(CACHE_RECEIPT_TABLE)
							.where({
								namespace: nsOf(this.options),
								table_name: t.table,
								creation_request_id: String(r.creation_request_id),
							})
							.delete()
				}
			}
			// The epoch advances only when the retained floor actually moves:
			// a no-op maintenance run must not invalidate live cursors.
			const advanced = floor > Number(store.oldest_boundary)
			const epoch = advanced ? Number(store.retention_epoch) + 1 : Number(store.retention_epoch)
			// Replay epochs advance with retention maintenance: receipts from
			// invalidated epochs are reclaimed, and requests carrying an old
			// epoch are rejected as expired (never re-executed). Receipts in
			// the valid window survive cleanup.
			const replayEpochNow = Number(store.replay_epoch ?? 0)
			const retainReplayEpochs =
				retention.retainReplayEpochs ?? this.options.retention?.retainReplayEpochs ?? 1
			if (advanced) {
				await this.ensureBatchReceipts(trx)
				await trx(CACHE_BATCH_RECEIPT_TABLE)
					.where('replay_epoch', '<', replayEpochNow - retainReplayEpochs + 1)
					.delete()
				await trx(CACHE_STORE_TABLE)
					.where('store_id', this.descriptor.storeId)
					.update({
						retention_epoch: epoch,
						oldest_boundary: floor,
						replay_epoch: replayEpochNow + 1,
					})
			}
			return { retentionEpoch: epoch, oldestCursorBoundary: floor, retainOps }
		})
	}
}
export function createKnexCacheServer(
	knex: Knex,
	descriptor: CacheSyncStoreDescriptor,
	options?: CacheServerOptions
): KnexCacheServer {
	return new KnexCacheServer(knex, descriptor, options)
}
function refusedError(
	conflicts: CacheSyncConflict[],
	prePushChanges: CacheSyncRemoteChange[]
): Error {
	const e = new Error('__cache_push_refused__') as Error & {
		conflicts: CacheSyncConflict[]
		prePushChanges: CacheSyncRemoteChange[]
	}
	e.conflicts = conflicts
	e.prePushChanges = prePushChanges
	return e
}
