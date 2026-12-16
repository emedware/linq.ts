import type {
	DurableBatchEnvelope,
	DurableBatchScope,
	DurableBatchState,
	DurableBatchStorage,
} from '@linq.ts/core/durable-batches'
import {
	DURABLE_BATCH_IMMUTABLE_FIELDS,
	validateDurableBatchEnvelope,
} from '@linq.ts/core/durable-batches'
import { closeDatabase, type IdbDatabase, openDatabase } from './idb'
import { type SharedIdbTransaction, storeDelete, storeGet, storeGetAll, storePut } from './shared'
import type { IndexedDbConfig } from './types'

export const DURABLE_JOURNAL_STORE = '__durable_journal'

/** Standalone IDB config for the journal (separate database). */
export function durableJournalDbConfig(dbName: string, version = 1): IndexedDbConfig {
	return { dbName, version, stores: { [DURABLE_JOURNAL_STORE]: { keyPath: 'requestId' } } }
}

/**
 * IndexedDB journal for durable batches (task 2.1). Two modes:
 *  - standalone: owns `config`'s database (journal store created there);
 *  - shared scope: `journalStore` lives in an EXISTING database and
 *    `acknowledgeInTransaction` lets consumer work share the cache's
 *    native transaction (one database scope, via `runSharedIdbTransaction`).
 * Conditional transitions check state + ownerGeneration inside the same
 * readwrite transaction. Quota/put failures reject (and prevent send).
 * NOTE: a browser storage commit survives normal persistence only;
 * clearing/evicting storage removes recovery state — this is a documented
 * boundary, not a durability guarantee beyond the platform's.
 */
export class IdbDurableBatchStorage implements DurableBatchStorage {
	private readonly journalStore: string
	constructor(
		private readonly config: IndexedDbConfig,
		options?: { journalStore?: string }
	) {
		this.journalStore = options?.journalStore ?? DURABLE_JOURNAL_STORE
	}
	get storeName(): string {
		return this.journalStore
	}
	private async withDb<T>(fn: (db: IdbDatabase) => Promise<T>): Promise<T> {
		const db = await openDatabase(this.config)
		try {
			return await fn(db)
		} finally {
			closeDatabase(db)
		}
	}
	private async tx<T>(
		mode: 'readonly' | 'readwrite',
		fn: (store: import('./idb').IdbObjectStore) => Promise<T>
	): Promise<T> {
		return this.withDb(async (db) => {
			const tx = db.transaction(this.journalStore, mode)
			const done = new Promise<void>((resolve, reject) => {
				tx.oncomplete = () => resolve()
				tx.onerror = () => reject(new Error('IndexedDB journal transaction failed'))
				tx.onabort = () => reject(new Error('IndexedDB journal transaction aborted'))
			})
			try {
				const out = await fn(tx.objectStore(this.journalStore))
				if (mode === 'readwrite') await done
				return out
			} catch (e) {
				try {
					tx.abort()
				} catch {
					/* ignore */
				}
				await done.catch(() => undefined)
				throw e
			}
		})
	}
	async prepare(envelope: DurableBatchEnvelope): Promise<void> {
		validateDurableBatchEnvelope(envelope)
		await this.tx('readwrite', async (store) => {
			const existing = await storeGet(store, envelope.requestId)
			if (existing != null)
				throw new Error(`durable-batch '${envelope.requestId}' already prepared.`)
			await storePut(store, structuredCloneSafe(envelope))
		})
	}
	async get(requestId: string): Promise<DurableBatchEnvelope | null> {
		const v = await this.tx('readonly', (store) => storeGet(store, requestId))
		return v == null ? null : (v as DurableBatchEnvelope)
	}
	async list(scope?: Partial<DurableBatchScope>): Promise<DurableBatchEnvelope[]> {
		const all = (await this.tx('readonly', (store) => storeGetAll(store))) as DurableBatchEnvelope[]
		if (!scope) return all
		return all.filter(
			(e) =>
				(scope.endpoint === undefined || e.scope.endpoint === scope.endpoint) &&
				(scope.storeId === undefined || e.scope.storeId === scope.storeId) &&
				(scope.pov === undefined || e.scope.pov === scope.pov)
		)
	}
	private checkExpect(
		current: DurableBatchEnvelope,
		expect: { state?: DurableBatchState; ownerGeneration?: number }
	): void {
		if (expect.state !== undefined && current.state !== expect.state)
			throw new Error(
				`durable-batch '${current.requestId}' state mismatch: expected '${expect.state}', found '${current.state}' (stale owner?).`
			)
		if (expect.ownerGeneration !== undefined && current.ownerGeneration !== expect.ownerGeneration)
			throw new Error(
				`durable-batch '${current.requestId}' owner mismatch: expected generation ${expect.ownerGeneration}, found ${current.ownerGeneration} (stale owner?).`
			)
	}
	async transition(
		requestId: string,
		expect: { state?: DurableBatchState; ownerGeneration?: number },
		patch: Partial<DurableBatchEnvelope>,
		now = Date.now()
	): Promise<DurableBatchEnvelope> {
		return this.tx('readwrite', async (store) => {
			const current = (await storeGet(store, requestId)) as DurableBatchEnvelope | undefined
			if (!current) throw new Error(`durable-batch '${requestId}' not found.`)
			this.checkExpect(current, expect)
			for (const f of DURABLE_BATCH_IMMUTABLE_FIELDS)
				if (
					f in patch &&
					JSON.stringify((patch as Record<string, unknown>)[f]) !==
						JSON.stringify((current as unknown as Record<string, unknown>)[f])
				)
					throw new Error(
						`durable-batch '${requestId}': transition cannot modify immutable field '${f}'.`
					)
			const next: DurableBatchEnvelope = {
				...structuredCloneSafe(current),
				...patch,
				requestId,
				scope: current.scope,
				payloadJson: current.payloadJson,
				meta: current.meta,
				version: current.version,
				operationKind: current.operationKind,
				preparedAt: current.preparedAt,
				updatedAt: now,
			}
			await storePut(store, structuredCloneSafe(next))
			return next
		})
	}
	async acknowledge<T>(
		requestId: string,
		expect: { state?: DurableBatchState; ownerGeneration?: number },
		apply: () => Promise<T> | T
	): Promise<T> {
		return this.tx('readwrite', async (store) => {
			const current = (await storeGet(store, requestId)) as DurableBatchEnvelope | undefined
			if (!current) throw new Error(`durable-batch '${requestId}' not found.`)
			this.checkExpect(current, expect)
			const maybe = apply() as Promise<T> | T
			// IndexedDB transactions auto-commit when the event loop turns: a
			// genuinely async `apply` cannot be made transactional here.
			// Detect a thenable and fail loudly (record unchanged) pointing at
			// the shared-transaction hook instead of silently losing atomicity.
			if (maybe != null && typeof (maybe as { then?: unknown }).then === 'function') {
				void (maybe as Promise<T>).catch(() => undefined)
				throw new Error(
					'durable-batch acknowledge: async apply cannot run inside an IndexedDB transaction (it auto-commits between awaits). Use synchronous store work, or acknowledgeInTransaction(tx, ...) inside runSharedIdbTransaction so consumer writes share the native transaction.'
				)
			}
			const out = maybe as T
			const next: DurableBatchEnvelope = {
				...structuredCloneSafe(current),
				state: 'completed',
				updatedAt: Date.now(),
			}
			await storePut(store, structuredCloneSafe(next))
			return out
		})
	}
	/**
	 * Shared-transaction acknowledgement: run `apply(tx)` (consumer native
	 * IDB work on `tx`) and complete the journal record in the SAME
	 * `runSharedIdbTransaction` — used by BrowserCachedStore so rows,
	 * mappings, cursor, and journal completion commit together.
	 */
	async acknowledgeInTransaction<T>(
		tx: SharedIdbTransaction,
		requestId: string,
		expect: { state?: DurableBatchState; ownerGeneration?: number },
		apply: (tx: SharedIdbTransaction) => Promise<T> | T
	): Promise<T> {
		const store = tx.objectStore(this.journalStore)
		const current = (await storeGet(store, requestId)) as DurableBatchEnvelope | undefined
		if (!current) throw new Error(`durable-batch '${requestId}' not found.`)
		this.checkExpect(current, expect)
		const out = await apply(tx)
		const next: DurableBatchEnvelope = {
			...structuredCloneSafe(current),
			state: 'completed',
			updatedAt: Date.now(),
		}
		await storePut(store, structuredCloneSafe(next))
		return out
	}
	async cleanup(terminalBefore: number): Promise<number> {
		return this.tx('readwrite', async (store) => {
			const all = (await storeGetAll(store)) as DurableBatchEnvelope[]
			let removed = 0
			for (const e of all) {
				if (e.state === 'completed' && e.updatedAt <= terminalBefore) {
					await storeDelete(store, e.requestId)
					removed++
				}
			}
			return removed
		})
	}
	async remove(requestId: string): Promise<void> {
		await this.tx('readwrite', (store) => storeDelete(store, requestId))
	}
}

function structuredCloneSafe<T>(v: T): T {
	const sc = (globalThis as { structuredClone?: <U>(x: U) => U }).structuredClone
	return typeof sc === 'function' ? sc(v) : (JSON.parse(JSON.stringify(v)) as T)
}

export function createIdbDurableBatchStorage(
	config: IndexedDbConfig,
	options?: { journalStore?: string }
): IdbDurableBatchStorage {
	return new IdbDurableBatchStorage(config, options)
}
