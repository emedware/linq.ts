/// <reference types="vite/client" />
// Shared inventory store: schema, deterministic seed, marker + write helpers.
// The init marker lives in the same object store under a reserved key and is
// filtered out of every inventory query; reset only touches fixture rows.

import '@linq.ts/core/mem-order'
import '@linq.ts/core/mem-set'
import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-aggregate'
import { from } from '@linq.ts/core/sync'
import { IndexedDbStore } from '@linq.ts/idb'

export type Item = {
	id: number
	name: string
	category: string
	quantity: number
	kind?: 'item' | 'fixture-init'
}

export const MARKER_ID = -1
export const MARKER_KEY = '__idb_browser_fixture_init_v1__'
export const DB_NAME = 'linq-idb-browser-fixture'
export const STORE = 'inventory'
export const PAGE_SIZE = 3

export const provider = new IndexedDbStore({
	dbName: DB_NAME,
	version: 1,
	stores: {
		[STORE]: {
			keyPath: 'id',
			indexes: [{ name: 'by-category', keyPath: 'category' }],
		},
	},
})

// Fixed seed: 8 rows, two pages of 3+, duplicate quantities (tie-break), 4 categories.
export const SEED: Item[] = [
	{ id: 1, name: 'Apple', category: 'fruit', quantity: 5 },
	{ id: 2, name: 'Banana', category: 'fruit', quantity: 5 },
	{ id: 3, name: 'Carrot', category: 'veg', quantity: 2 },
	{ id: 4, name: 'Desk', category: 'office', quantity: 9 },
	{ id: 5, name: 'Eggplant', category: 'veg', quantity: 7 },
	{ id: 6, name: 'Folder', category: 'office', quantity: 2 },
	{ id: 7, name: 'Grapes', category: 'fruit', quantity: 7 },
	{ id: 8, name: 'Hammer', category: 'tools', quantity: 4 },
]

export const items = provider.store<Item>(STORE)

/** Inventory root: every query excludes the fixture-init marker. */
export const inventory = () => provider.from<Item>(STORE).where((r) => r.kind !== 'fixture-init')

/** Seed once per fixture database lifecycle; reloads see the marker and skip. */
export async function ensureSeeded(): Promise<void> {
	// NOTE: partial-object match — the lambda parser only compiles
	// lambda-parameter properties, so MARKER_ID cannot close over a lambda.
	const existing = await provider
		.from<Item & { key?: string }>(STORE)
		.where({ id: MARKER_ID })
		.toArray()
		.catch(() => null)
	if (existing === null) {
		// Store missing (fresh origin): insert seed first — the insert opens
		// the DB through the provider, creating the store via onupgradeneeded.
		await provider.execute(items, { kind: 'insert', rows: SEED })
	} else if (existing.some((m) => m.key === MARKER_KEY)) {
		return
	} else if ((await inventory().count()) > 0) {
		// Rows but no marker: legacy state — write the marker only.
	} else {
		// Empty store, no marker: seed rows.
		await provider.execute(items, { kind: 'insert', rows: SEED })
	}
	await provider.execute(items, {
		kind: 'upsert',
		match: { id: MARKER_ID } as Partial<Item>,
		insert: {
			id: MARKER_ID,
			name: MARKER_KEY,
			category: '__fixture__',
			quantity: 0,
			kind: 'fixture-init',
			key: MARKER_KEY,
		} as Item,
		patch: {},
	})
}

/** Fixture-only reset: delete inventory rows + marker, then reseed. */
export async function resetFixture(): Promise<void> {
	const rows = await inventory().toArray()
	if (rows.length > 0) {
		await provider.execute(items, {
			kind: 'deleteFrom',
			source: from(rows),
			match: (a: Item, b: Item) => a.id === b.id,
			allowFullTable: true,
		})
	}
	await provider.execute(items, { kind: 'delete', match: { id: MARKER_ID } })
	await ensureSeeded()
}

/** Delete every inventory row; the marker stays so reload stays empty. */
export async function deleteAllItems(): Promise<number> {
	const rows = await inventory().toArray()
	if (rows.length > 0) {
		await provider.execute(items, {
			kind: 'deleteFrom',
			source: from(rows),
			match: (a: Item, b: Item) => a.id === b.id,
			allowFullTable: true,
		})
	}
	return rows.length
}

import type { CacheSyncStoreDescriptor, CacheSyncTransport } from '@linq.ts/core/cache-sync'
// --- Cached-store exercise (add-browser-cached-store 6.2): in-page fake
// transport stands in for the SQL server; two POVs, offline insert, conflict.
import { BrowserCachedStore, cachedDbConfig } from '@linq.ts/idb/cache'

export interface CacheRow {
	id: number
	name: string
}
export const cacheDescriptor: CacheSyncStoreDescriptor = {
	storeId: 'fixture-cache',
	schemaGeneration: 'v1',
	tables: [{ table: 'items', keyColumns: ['id'], generatedKeyColumn: 'id' }],
}
export let dropNextAck = false
export const remoteRows: CacheRow[] = [{ id: 1, name: 'remote-1' }]
let remoteSeq = 2
let boundary = 1
export const fakeTransport: CacheSyncTransport = {
	async describe(storeId) {
		return {
			storeId,
			schemaGeneration: 'v1',
			cacheable: true,
			tables: cacheDescriptor.tables,
			authGeneration: 'demo',
			retention: { retentionEpoch: 0, oldestCursorBoundary: 0 },
			replay: { supported: true, replayEpoch: 0, replayToken: 'rpe-0', retentionEpoch: 0 },
		}
	},
	async pull() {
		const { encodeCacheSyncCursor } = await import('@linq.ts/core/cache-sync')
		return {
			storeId: 'fixture-cache',
			snapshot: boundary === 1,
			rows: remoteRows.map((row) => ({ table: 'items', row: { ...row } })),
			deletedKeys: [],
			nextCursor: encodeCacheSyncCursor({
				storeId: 'fixture-cache',
				schemaGeneration: 'v1',
				authGeneration: 'demo',
				retentionEpoch: 0,
				boundary,
			}),
			schemaGeneration: 'v1',
		}
	},
	async push(req) {
		const { encodeCacheSyncCursor } = await import('@linq.ts/core/cache-sync')
		// Replay dedup (add-durable-client-batches): same batchRequestId returns
		// the original recorded result without re-applying effects.
		if (req.batchRequestId && replayCache.has(req.batchRequestId))
			return structuredClone(replayCache.get(req.batchRequestId)) as never
		const recordReplay = (out: unknown) => {
			if (req.batchRequestId) replayCache.set(req.batchRequestId, structuredClone(out) as never)
		}
		for (const c of req.changes) {
			if (c.op === 'insert') {
				const id = remoteSeq++
				remoteRows.push({ id, name: String((c.row as unknown as CacheRow)?.name) })
				;(c as unknown as { _srv?: number })._srv = id
			}
		}
		const mappings = req.changes
			.filter((c) => c.op === 'insert')
			.map((c) => ({
				table: c.table,
				temporaryKey: c.key,
				serverKey: (c as unknown as { _srv: number })._srv,
				row: remoteRows.find((r) => r.id === (c as unknown as { _srv: number })._srv) as unknown as
					| Record<string, unknown>
					| undefined,
			}))
		boundary++
		const accepted = {
			status: 'accepted',
			storeId: 'fixture-cache',
			nextCursor: encodeCacheSyncCursor({
				storeId: 'fixture-cache',
				schemaGeneration: 'v1',
				authGeneration: 'demo',
				retentionEpoch: 0,
				boundary,
			}),
			prePushChanges: [],
			mappings,
			acceptedRows: [],
			affected: mappings.length,
			noOps: [],
		}
		recordReplay(accepted)
		if (dropNextAck) {
			dropNextAck = false
			throw new Error('ack dropped (fixture)')
		}
		return accepted as never
	},
}
export const replayCache = new Map<string, unknown>()
export const cacheStore = new BrowserCachedStore(
	cachedDbConfig('linq-idb-cache-fixture', 3),
	cacheDescriptor,
	{ pov: 'alice', transport: fakeTransport }
)
;(
	globalThis as unknown as { __cacheStore: unknown; __remoteMutate: (name: string) => void }
).__cacheStore = cacheStore
;(globalThis as unknown as { __remoteMutate: (name: string) => void }).__remoteMutate = (
	name: string
) => {
	remoteRows[0]!.name = name
	boundary++
}
export async function runCacheScenario(): Promise<string> {
	const log: string[] = []
	log.push(`pull:${(await cacheStore.pull()).status}`)
	log.push(`rows:${JSON.stringify(await cacheStore.from<CacheRow>('items').toArray())}`)
	const ins = await cacheStore.from<CacheRow>('items').insertGet([{ id: 0, name: 'offline' }])
	log.push(`temp:${ins[0]?.id}`)
	log.push(`push:${(await cacheStore.push()).status}`)
	log.push(`after:${JSON.stringify(await cacheStore.from<CacheRow>('items').toArray())}`)
	// Durable recovery (add-durable-client-batches): one lost ack, then recover.
	dropNextAck = true
	await cacheStore.from<CacheRow>('items').insert([{ id: 0, name: 'durable-1' }])
	log.push(`lostPush:${(await cacheStore.push()).status}`)
	log.push(`journal:${(await cacheStore.durableSubmission())?.state}`)
	dropNextAck = false
	log.push(`recover:${(await cacheStore.recoverDurable()).status}`)
	log.push(`remote:${remoteRows.length}`)
	cacheStore.setPOV('bob')
	log.push(`bob:${JSON.stringify(await cacheStore.from<CacheRow>('items').toArray())}`)
	cacheStore.setPOV('alice')
	return log.join('\n')
}
