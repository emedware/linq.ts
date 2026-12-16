import type { IndexedDbConfig } from './types'

export interface IdbFactory {
	open(name: string, version?: number): IdbOpenRequest
	cmp(a: unknown, b: unknown): number
}
export interface IdbOpenRequest {
	onsuccess: ((ev: { target: { result: IdbDatabase } }) => void) | null
	onerror: ((ev: { target: { error?: unknown } }) => void) | null
	onupgradeneeded:
		| ((ev: { target: { result: IdbDatabase; transaction: IdbTransaction } }) => void)
		| null
}
export interface IdbDatabase {
	readonly objectStoreNames: { contains(name: string): boolean; length: number }
	close(): void
	transaction(storeNames: string | string[], mode?: string): IdbTransaction
	createObjectStore(
		name: string,
		options?: { keyPath?: string | string[] | null; autoIncrement?: boolean }
	): IdbObjectStore
}
export interface IdbTransaction {
	objectStore(name: string): IdbObjectStore
	abort(): void
	oncomplete: ((ev: unknown) => void) | null
	onerror: ((ev: unknown) => void) | null
	onabort: ((ev: unknown) => void) | null
}
export interface IdbObjectStore {
	readonly indexNames: { contains(name: string): boolean }
	index(name: string): IdbIndex
	openCursor(range?: unknown, direction?: string): IdbCursorRequest
	getAll(range?: unknown, count?: number): IdbDataRequest
	get(key: unknown): IdbDataRequest
	add(value: unknown, key?: unknown): IdbDataRequest
	put(value: unknown, key?: unknown): IdbDataRequest
	delete(key: unknown): IdbDataRequest
	clear(): IdbDataRequest
	createIndex(
		name: string,
		keyPath: string | string[],
		options?: { unique?: boolean; multiEntry?: boolean }
	): void
}
export interface IdbIndex {
	openCursor(range?: unknown, direction?: string): IdbCursorRequest
	getAll(range?: unknown, count?: number): IdbDataRequest
}
export interface IdbCursorRequest {
	onsuccess: ((ev: { target: { result: IdbCursor | null } }) => void) | null
	onerror: ((ev: { target: { error?: unknown } }) => void) | null
}
export interface IdbCursor {
	readonly value: unknown
	readonly primaryKey?: unknown
	continue(): void
	delete(): IdbDataRequest
}
export interface IdbDataRequest {
	onsuccess: ((ev: { target: { result: unknown } }) => void) | null
	onerror: ((ev: { target: { error?: unknown } }) => void) | null
	readonly result?: unknown
}
export interface IdbKeyRangeFactory {
	only(value: unknown): unknown
	lowerBound(value: unknown, open?: boolean): unknown
	upperBound(value: unknown, open?: boolean): unknown
	bound(lower: unknown, upper: unknown, lowerOpen?: boolean, upperOpen?: boolean): unknown
}

export function idbFactory(): IdbFactory {
	const g = globalThis as Record<string, unknown>
	const idb = g.indexedDB as IdbFactory | undefined
	if (idb == null || typeof idb.open !== 'function') throw missingGlobal()
	return idb
}
export function idbKeyRange(): IdbKeyRangeFactory {
	const g = globalThis as Record<string, unknown>
	const kr = g.IDBKeyRange as IdbKeyRangeFactory | undefined
	if (kr == null || typeof kr.only !== 'function') throw missingGlobal()
	return kr
}
function missingGlobal(): Error {
	return new Error(
		'IndexedDB is unavailable: no `indexedDB` global. ' +
			'In browsers it ships natively; in Node register a polyfill in tests ' +
			"(e.g. `import 'fake-indexeddb/auto'` from the `fake-indexeddb` devDependency)."
	)
}
export function requestToPromise<T>(
	bind: (ok: (v: T) => void, err: (e: unknown) => void) => void
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		try {
			bind(resolve, reject)
		} catch (e) {
			reject(e)
		}
	})
}
export function openDatabase(config: IndexedDbConfig): Promise<IdbDatabase> {
	const factory = idbFactory()
	return requestToPromise<IdbDatabase>((resolve, reject) => {
		let req: IdbOpenRequest
		try {
			req = factory.open(config.dbName, config.version ?? 1)
		} catch (e) {
			reject(e)
			return
		}
		req.onupgradeneeded = (ev) => {
			const db = ev.target.result
			const tx = ev.target.transaction
			for (const [storeName, decl] of Object.entries(config.stores)) {
				let store: IdbObjectStore
				if (db.objectStoreNames.contains(storeName)) store = tx.objectStore(storeName)
				else
					store = db.createObjectStore(storeName, {
						keyPath: decl.keyPath ?? undefined,
						autoIncrement: decl.autoIncrement,
					})
				for (const idx of decl.indexes ?? []) {
					if (!store.indexNames.contains(idx.name))
						store.createIndex(idx.name, idx.keyPath, idx.options)
				}
			}
		}
		req.onsuccess = (ev) => resolve(ev.target.result)
		req.onerror = (ev) =>
			reject(ev.target.error ?? new Error(`IndexedDB open failed for '${config.dbName}'`))
	})
}
export function txPromise(tx: IdbTransaction): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		tx.oncomplete = () => resolve()
		tx.onerror = () => reject(new Error('IndexedDB transaction failed'))
		tx.onabort = () => reject(new Error('IndexedDB transaction aborted'))
	})
}

/** Close a database connection once its transactions settle (fake-indexeddb
 * throws InvalidStateError on new transactions if close() lands while a
 * cursor transaction is still active: defer until the raw queue drains). */
export function closeDatabase(db: IdbDatabase): void {
	try {
		const raw = (db as unknown as { _rawDatabase?: { transactions?: { _state?: string }[] } })
			._rawDatabase
		const active = (raw?.transactions ?? []).some((t) => t._state === 'active')
		if (active) {
			setTimeout(() => {
				try {
					db.close()
				} catch {}
			}, 0)
			return
		}
		db.close()
	} catch {}
}
