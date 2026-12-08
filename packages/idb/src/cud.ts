import {
	assertReadableQueryable,
	type Match,
	type Patch,
	type WriteCommand,
	type WriteTarget,
} from '@linq.ts/core/provide'
import type { IdbDatabase } from './idb'
import { closeDatabase, openDatabase, requestToPromise, txPromise } from './idb'
import type { IndexedDbConfig, IndexedDbStoreDecl } from './types'

function cloneRow<Entry extends object>(row: Entry): Entry {
	const sc = (globalThis as { structuredClone?: <T>(v: T) => T }).structuredClone
	if (typeof sc === 'function') return sc(row)
	return JSON.parse(JSON.stringify(row)) as Entry
}
function toArrayPredicate<Entry extends object>(match: Match<Entry>): (row: Entry) => boolean {
	if (typeof match === 'function') return (row: Entry) => match(cloneRow(row))
	return (row: Entry) => {
		for (const [k, w] of Object.entries(match)) {
			if (w === undefined) continue
			const a = (row as Record<string, unknown>)[k]
			if (w === null) {
				if (a !== null) return false
				continue
			}
			if (JSON.stringify(a) !== JSON.stringify(w)) {
				const { stableKey } = require_stableKey()
				if (stableKey(a) !== stableKey(w)) return false
			}
		}
		return true
	}
}
function require_stableKey(): { stableKey(v: unknown): string } {
	return { stableKey: (v: unknown) => JSON.stringify(v) ?? 'undefined' }
}
function definedPatch<Entry extends object>(patch: Partial<Entry>): Partial<Entry> {
	const out: Record<string, unknown> = {}
	for (const [k, v] of Object.entries(patch)) if (v !== undefined) out[k] = v
	return out as Partial<Entry>
}
function assertSingle(expected: 'one' | undefined, count: number, op: string): void {
	if (expected !== 'one') return
	if (count === 0) throw new Error(`Expected exactly one row for ${op}, but no rows matched.`)
	if (count > 1) throw new Error(`Expected exactly one row for ${op}, but ${count} rows matched.`)
}
function keyOfRow(
	row: Record<string, unknown>,
	keyPath: string | string[] | null | undefined
): unknown {
	if (keyPath == null) return undefined
	if (Array.isArray(keyPath)) return keyPath.map((k) => row[k])
	return row[keyPath]
}
async function readAll(db: IdbDatabase, storeName: string): Promise<Record<string, unknown>[]> {
	const tx = db.transaction(storeName, 'readonly')
	const store = tx.objectStore(storeName)
	return requestToPromise<Record<string, unknown>[]>((resolve, reject) => {
		const req = store.getAll()
		req.onsuccess = (ev) =>
			resolve(((ev.target.result as unknown[]) ?? []) as Record<string, unknown>[])
		req.onerror = (ev) => reject(ev.target.error ?? new Error('IndexedDB getAll failed'))
	})
}
type IdbCommandCtx = {
	db: IdbDatabase
	storeName: string
	decl: IndexedDbStoreDecl
	config: IndexedDbConfig
}

type IdbCommandHandler = (
	ctx: IdbCommandCtx,
	command: any,
	result: 'count' | 'rows'
) => Promise<number | readonly any[]>

async function runIdbUpsert<Target extends object, Source>(
	ctx: IdbCommandCtx,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'upsert' }>,
	result: 'count' | 'rows'
): Promise<number | readonly Target[]> {
	const pred = toArrayPredicate(command.match as Match<Target>)
	const cur = (await readAll(ctx.db, ctx.storeName)) as Target[]
	if (cur.some(pred))
		return runUpdate(
			ctx.db,
			ctx.storeName,
			ctx.decl,
			command.match as Match<Target>,
			command.patch as Patch<Target>,
			undefined,
			result
		)
	return runInsert(ctx.db, ctx.storeName, [command.insert], result)
}

async function runIdbDeleteFrom<Target extends object, Source>(
	ctx: IdbCommandCtx,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>,
	result: 'count' | 'rows'
): Promise<number | readonly Target[]> {
	// The source read opens its own connection; release ours first
	// (fake-indexeddb serializes connections and real IDB blocks
	// version-change/reopen while connections are open).
	closeDatabase(ctx.db)
	const materialized = await materializeIdbDeleteSource<Target, Source>(command)
	const reopened = await openDatabase(ctx.config)
	try {
		return await runDeleteFromPlanned(
			reopened,
			ctx.storeName,
			ctx.decl,
			command,
			materialized,
			result
		)
	} finally {
		closeDatabase(reopened)
	}
}

const idbCommandHandlers: Record<WriteCommand<any, any>['kind'], IdbCommandHandler> = {
	insert: (ctx, command, result) => runInsert(ctx.db, ctx.storeName, command.rows, result),
	update: (ctx, command, result) =>
		runUpdate(
			ctx.db,
			ctx.storeName,
			ctx.decl,
			command.match as Match<any>,
			command.patch as Patch<any>,
			command.expected,
			result
		),
	delete: (ctx, command, result) =>
		runDelete(ctx.db, ctx.storeName, command.match as Match<any>, command.expected, result),
	upsert: (ctx, command, result) => runIdbUpsert(ctx, command, result),
	mergeFrom: () => {
		throw new Error(
			'IndexedDB mergeFrom is not supported: multi-store atomic transactions need shared IDBDatabase scope the provider does not coordinate. Stage reads per store and write per-store instead.'
		)
	},
	deleteFrom: (ctx, command, result) => runIdbDeleteFrom(ctx, command, result),
}

export async function runIdbCommand<Target extends object, Source>(
	config: IndexedDbConfig,
	target: Pick<WriteTarget<Target, string>, 'handle'>,
	command: WriteCommand<Target, Source>,
	result: 'count' | 'rows'
): Promise<number | readonly Target[]> {
	const storeName = target.handle
	if (typeof storeName !== 'string' || storeName.length === 0)
		throw new Error('IndexedDB write target must carry a store name handle.')
	const decl = config.stores[storeName]
	if (!decl)
		throw new Error(
			`IndexedDB store '${storeName}' is not declared in the provider schema (db '${config.dbName}').`
		)
	const db = await openDatabase(config)
	try {
		if (!db.objectStoreNames.contains(storeName))
			throw new Error(
				`IndexedDB store '${storeName}' does not exist in database '${config.dbName}'. Declare it under \`stores: { ${storeName}: { ... } }\` and bump \`version\` so \`onupgradeneeded\` creates it.`
			)
		return await idbCommandHandlers[command.kind]({ db, storeName, decl, config }, command, result)
	} finally {
		closeDatabase(db)
	}
}
async function runInsert<Target extends object>(
	db: IdbDatabase,
	storeName: string,
	rows: readonly Target[],
	result: 'count' | 'rows'
): Promise<number | readonly Target[]> {
	if (rows.length === 0) return result === 'count' ? 0 : []
	const stored = rows.map(cloneRow)
	const tx = db.transaction(storeName, 'readwrite')
	const store = tx.objectStore(storeName)
	const done = txPromise(tx)
	for (const row of stored) {
		await requestToPromise<unknown>((resolve, reject) => {
			const req = store.add(cloneRow(row))
			req.onsuccess = () => resolve(req.result)
			req.onerror = (ev) =>
				reject(ev.target.error ?? new Error('IndexedDB insert failed (duplicate key?)'))
		})
	}
	await done
	return result === 'count' ? stored.length : stored.map(cloneRow)
}
async function runUpdate<Target extends object>(
	db: IdbDatabase,
	storeName: string,
	decl: IndexedDbStoreDecl,
	match: Match<Target>,
	patch: Patch<Target>,
	expected: 'one' | undefined,
	result: 'count' | 'rows'
): Promise<number | readonly Target[]> {
	const pred = toArrayPredicate(match)
	const current = (await readAll(db, storeName)) as Target[]
	const idx: number[] = []
	current.forEach((r, i) => {
		if (pred(r)) idx.push(i)
	})
	assertSingle(expected, idx.length, 'update')
	const patches = idx.map((i) =>
		typeof patch === 'function'
			? definedPatch((patch as (r: Target) => Partial<Target>)(cloneRow(current[i])))
			: definedPatch(patch as Partial<Target>)
	)
	const tx = db.transaction(storeName, 'readwrite')
	const store = tx.objectStore(storeName)
	const done = txPromise(tx)
	const out: Target[] = []
	for (let k = 0; k < idx.length; k++) {
		const next = {
			...(current[idx[k] as number] as Record<string, unknown>),
			...(patches[k] as Record<string, unknown>),
		}
		const hasInlineKey = decl.keyPath != null
		await requestToPromise<unknown>((resolve, reject) => {
			const req = hasInlineKey
				? store.put(cloneRow(next))
				: store.put(cloneRow(next), keyOfRow(next, decl.keyPath) as never)
			req.onsuccess = () => resolve(req.result)
			req.onerror = (ev) => reject(ev.target.error ?? new Error('IndexedDB update failed'))
		})
		out.push(cloneRow(next as Target))
	}
	await done
	return result === 'count' ? out.length : out
}
async function materializeIdbDeleteSource<Target extends object, Source>(
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): Promise<Source[]> {
	assertReadableQueryable(command.source, 'deleteFrom')
	if (typeof command.match !== 'function') {
		throw new Error('deleteFrom match must be a (target, source) predicate.')
	}
	const sync = (command.source as unknown as { syncQueryable?: { toArray(): unknown } })
		.syncQueryable
	try {
		const raw: unknown =
			sync !== undefined
				? sync.toArray()
				: await (command.source as unknown as { toArray(): Promise<unknown> }).toArray()
		if (
			raw == null ||
			typeof raw === 'string' ||
			typeof (raw as Iterable<Source>)[Symbol.iterator] !== 'function'
		) {
			throw new Error('deleteFrom source must be enumerable before changing the target.')
		}
		return [...(raw as Iterable<Source>)].map((row) => cloneRow(row as object) as Source)
	} catch (e) {
		if (
			e instanceof Error &&
			/deleteFrom source must be enumerable|write-only command|deleteFrom source must be a queryable/.test(
				e.message
			)
		) {
			throw e
		}
		throw new Error(`deleteFrom source must be enumerable before changing the target.`)
	}
}

async function runDeleteFromPlanned<Target extends object, Source>(
	db: IdbDatabase,
	storeName: string,
	decl: IndexedDbStoreDecl,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>,
	sourceRows: readonly Source[],
	result: 'count' | 'rows'
): Promise<number | readonly Target[]> {
	void decl
	const match = (command as { match: (target: Target, source: Source) => boolean }).match
	const current = (await readAll(db, storeName)) as Target[]
	// Plan fully before mutating: clone discipline mirrors `delete` (match on
	// clones); idempotent — each target listed once regardless of fan-out.
	const hits = new Set<number>()
	for (let t = 0; t < current.length; t++) {
		const snap = cloneRow(current[t])
		for (let s = 0; s < sourceRows.length; s++) {
			const hit = (match as (t: Target, s: Source) => boolean)(
				cloneRow(snap),
				cloneRow(sourceRows[s] as unknown as object) as unknown as Source
			)
			if (hit) {
				hits.add(t)
				break
			}
		}
	}
	const indices = [...hits].sort((a, b) => a - b)
	if (current.length > 0 && indices.length === current.length && !command.allowFullTable) {
		throw new Error(
			'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
		)
	}
	assertSingle(command.expected, indices.length, 'deleteFrom')
	const removed = indices.map((i) => cloneRow(current[i]))
	// Consume one planned pre-image per cursor hit: duplicate-valued rows each
	// delete exactly once, in a single readwrite transaction.
	const remaining = [...removed]
	const tx = db.transaction(storeName, 'readwrite')
	const store = tx.objectStore(storeName)
	const done = txPromise(tx)
	await requestToPromise<void>((resolve, reject) => {
		const req = store.openCursor()
		req.onsuccess = (ev) => {
			const cursor = ev.target.result
			if (cursor === null) {
				resolve()
				return
			}
			try {
				const value = cursor.value as Target
				const at = remaining.findIndex((gone) => JSON.stringify(value) === JSON.stringify(gone))
				if (at !== -1) {
					remaining.splice(at, 1)
					const del = cursor.delete()
					void del
				}
			} catch (e) {
				reject(e)
				return
			}
			try {
				cursor.continue()
			} catch (e) {
				reject(e)
			}
		}
		req.onerror = (ev) => reject(ev.target.error ?? new Error('IndexedDB delete failed'))
	})
	await done
	return result === 'count' ? removed.length : removed.map(cloneRow)
}

async function runDelete<Target extends object>(
	db: IdbDatabase,
	storeName: string,
	match: Match<Target>,
	expected: 'one' | undefined,
	result: 'count' | 'rows'
): Promise<number | readonly Target[]> {
	const pred = toArrayPredicate(match)
	const current = (await readAll(db, storeName)) as Target[]
	const matched = current.filter(pred)
	assertSingle(expected, matched.length, 'delete')
	const tx = db.transaction(storeName, 'readwrite')
	const store = tx.objectStore(storeName)
	const done = txPromise(tx)
	await requestToPromise<void>((resolve, reject) => {
		const req = store.openCursor()
		req.onsuccess = (ev) => {
			const cursor = ev.target.result
			if (cursor === null) {
				resolve()
				return
			}
			try {
				if (pred(cursor.value as Target)) {
					const del = cursor.delete()
					void del
				}
			} catch (e) {
				reject(e)
				return
			}
			try {
				cursor.continue()
			} catch (e) {
				reject(e)
			}
		}
		req.onerror = (ev) => reject(ev.target.error ?? new Error('IndexedDB delete failed'))
	})
	await done
	return result === 'count' ? matched.length : matched.map(cloneRow)
}
