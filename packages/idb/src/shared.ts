import {
	closeDatabase,
	type IdbDatabase,
	type IdbObjectStore,
	openDatabase,
	txPromise,
} from './idb'
import type { IndexedDbConfig } from './types'

export interface SharedIdbTransaction {
	readonly db: IdbDatabase
	readonly storeNames: readonly string[]
	objectStore(name: string): IdbObjectStore
}
export class IdbScopeError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'IdbScopeError'
	}
}
/**
 * Run `fn` inside ONE native readwrite transaction spanning `storeNames`.
 * Reads/writes inside `fn` are issued synchronously onto the native stores
 * (queue them without awaiting foreign promises, or the transaction
 * auto-closes). Resolves only on native `complete`; any failure aborts and
 * rejects after `onabort`, so no store is partially committed.
 */
export async function runSharedIdbTransaction<T>(
	config: IndexedDbConfig,
	storeNames: readonly string[],
	fn: (tx: SharedIdbTransaction) => Promise<T> | T,
	options?: { databases?: readonly string[] }
): Promise<T> {
	if (storeNames.length === 0)
		throw new IdbScopeError('shared IndexedDB transaction requires at least one object store.')
	if (new Set(storeNames).size !== storeNames.length)
		throw new IdbScopeError('shared IndexedDB transaction repeats an object store.')
	const dbs = options?.databases ?? []
	if (dbs.length > 0 && new Set(dbs).size > 1)
		throw new IdbScopeError(
			`Unsupported database scope: a shared transaction cannot span databases (${dbs.join(', ')}). Declare object stores in one database '${config.dbName}'.`
		)
	const db = await openDatabase(config)
	try {
		for (const name of storeNames) {
			if (!db.objectStoreNames.contains(name))
				throw new IdbScopeError(
					`IndexedDB store '${name}' does not exist in database '${config.dbName}'. Declare it and bump version so onupgradeneeded creates it.`
				)
			if (!config.stores[name])
				throw new IdbScopeError(
					`IndexedDB store '${name}' is not declared in the provider schema (db '${config.dbName}').`
				)
		}
		const tx = db.transaction([...storeNames], 'readwrite')
		const done = txPromise(tx)
		const handle: SharedIdbTransaction = {
			db,
			storeNames,
			objectStore(name: string) {
				if (!storeNames.includes(name))
					throw new IdbScopeError(
						`Object store '${name}' is outside the declared shared transaction scope (${storeNames.join(', ')}).`
					)
				return tx.objectStore(name)
			},
		}
		let result: T
		try {
			result = await fn(handle)
		} catch (e) {
			try {
				tx.abort()
			} catch {
				/* already aborted */
			}
			await done.catch(() => undefined)
			throw e
		}
		await done
		return result
	} finally {
		closeDatabase(db)
	}
}
export function reqPromise<T>(
	bind: (ok: (v: T) => void, err: (e: unknown) => void) => unknown
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		try {
			bind(resolve, reject)
		} catch (e) {
			reject(e)
		}
	})
}
export function storeGet(store: IdbObjectStore, key: unknown): Promise<unknown> {
	return reqPromise<unknown>((resolve, reject) => {
		const req = store.get(key)
		req.onsuccess = (ev) => resolve(ev.target.result)
		req.onerror = (ev) => reject(ev.target.error ?? new Error('IndexedDB get failed'))
	})
}
export function storeGetAll(store: IdbObjectStore): Promise<unknown[]> {
	return reqPromise<unknown[]>((resolve, reject) => {
		const req = store.getAll()
		req.onsuccess = (ev) => resolve((ev.target.result as unknown[]) ?? [])
		req.onerror = (ev) => reject(ev.target.error ?? new Error('IndexedDB getAll failed'))
	})
}
export function storePut(store: IdbObjectStore, value: unknown, key?: unknown): Promise<unknown> {
	return reqPromise<unknown>((resolve, reject) => {
		const req = key === undefined ? store.put(value) : store.put(value, key)
		req.onsuccess = () => resolve(req.result)
		req.onerror = (ev) => reject(ev.target.error ?? new Error('IndexedDB put failed'))
	})
}
export function storeAdd(store: IdbObjectStore, value: unknown, key?: unknown): Promise<unknown> {
	return reqPromise<unknown>((resolve, reject) => {
		const req = key === undefined ? store.add(value) : store.add(value, key)
		req.onsuccess = () => resolve(req.result)
		req.onerror = (ev) => reject(ev.target.error ?? new Error('IndexedDB add failed'))
	})
}
export function storeDelete(store: IdbObjectStore, key: unknown): Promise<unknown> {
	return reqPromise<unknown>((resolve, reject) => {
		const req = store.delete(key)
		req.onsuccess = () => resolve(req.result)
		req.onerror = (ev) => reject(ev.target.error ?? new Error('IndexedDB delete failed'))
	})
}
export function storeClear(store: IdbObjectStore): Promise<unknown> {
	return reqPromise<unknown>((resolve, reject) => {
		const req = store.clear()
		req.onsuccess = () => resolve(req.result)
		req.onerror = (ev) => reject(ev.target.error ?? new Error('IndexedDB clear failed'))
	})
}
