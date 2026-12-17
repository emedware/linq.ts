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
import { startAutoSync } from '@linq.ts/idb/cache-auto'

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
/** Incremental change log so pulls after a cursor can report remote changes (conflict detection). */
const changeLog: Array<{ boundary: number; row: CacheRow }> = []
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
	async pull(req?: { cursor?: string | null }) {
		const { encodeCacheSyncCursor, decodeCacheSyncCursor } = await import(
			'@linq.ts/core/cache-sync'
		)
		const snapshot = req?.cursor == null
		let changes: Array<{
			table: string
			key: number
			row: Record<string, unknown>
			changedAt: number
		}> = []
		if (!snapshot && req?.cursor) {
			let since = 0
			try {
				since = decodeCacheSyncCursor(req.cursor).boundary
			} catch {
				since = 0
			}
			changes = changeLog
				.filter((c) => c.boundary > since)
				.map((c) => ({ table: 'items', key: c.row.id, row: { ...c.row }, changedAt: 0 }))
		}
		return {
			storeId: 'fixture-cache',
			snapshot,
			rows: snapshot ? remoteRows.map((row) => ({ table: 'items', row: { ...row } })) : [],
			changes,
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
	changeLog.push({ boundary, row: { ...remoteRows[0]! } })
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
	// Auto-sync exercise (add-auto-cache-sync 3.2): leader-only across two
	// handles sharing one coordination queue, online/offline flapping, and
	// conflict barrier — all against the in-page fake transport above.
	log.push(...(await runAutoSyncScenario()))
	return log.join('\n')
}

export async function runAutoSyncScenario(): Promise<string[]> {
	const log: string[] = []
	const tabs: Array<{
		store: BrowserCachedStore
		events: Map<string, Set<() => void>>
		stop: () => void
	}> = []
	const mkEvents = () => {
		const listeners = new Map<string, Set<() => void>>()
		return {
			listeners,
			events: {
				addEventListener(type: string, fn: () => void) {
					const set = listeners.get(type) ?? new Set()
					set.add(fn)
					listeners.set(type, set)
				},
				removeEventListener(type: string, fn: () => void) {
					listeners.get(type)?.delete(fn)
				},
			},
			fire(type: string) {
				for (const fn of [...(listeners.get(type) ?? [])]) fn()
			},
		}
	}
	const mkTab = () => {
		const store = new BrowserCachedStore(
			cachedDbConfig('linq-idb-cache-auto-fixture', 3),
			cacheDescriptor,
			{
				pov: 'carol',
				transport: fakeTransport,
			}
		)
		const ev = mkEvents()
		let online = true
		const origFire = ev.fire
		ev.fire = (type: string) => {
			if (type === 'offline') online = false
			if (type === 'online') online = true
			origFire(type)
		}
		const handle = startAutoSync(store, {
			events: ev.events,
			startup: false,
			isOnline: () => online,
		})
		const tab = { store, events: ev.listeners, stop: () => handle.stop(), fire: ev.fire, handle }
		tabs.push(tab)
		return tab
	}
	try {
		const a = mkTab()
		const b = mkTab()
		for (let i = 0; i < 100 && !a.handle.isLeader; i++) await new Promise((r) => setTimeout(r, 0))
		log.push(`leaderA:${a.handle.isLeader}`)
		log.push(`leaderB:${b.handle.isLeader}`)
		a.handle.trigger()
		await a.handle.whenIdle()
		log.push(`rowsA:${(await a.store.from<CacheRow>('items').toArray()).length}`)
		// Offline flap: hidden/offline pauses, reconnect syncs the remote change.
		;(globalThis as unknown as { __remoteMutate: (name: string) => void }).__remoteMutate(
			'remote-auto'
		)
		a.fire('offline')
		a.handle.trigger()
		await new Promise((r) => setTimeout(r, 5))
		log.push(
			`offlineRows:${(await a.store.from<CacheRow>('items').toArray()).some((r) => r.name === 'remote-auto')}`
		)
		b.fire('online')
		a.fire('online')
		await a.handle.whenIdle()
		for (
			let i = 0;
			i < 50 &&
			!(await a.store.from<CacheRow>('items').toArray()).some((r) => r.name === 'remote-auto');
			i++
		)
			await new Promise((r) => setTimeout(r, 0))
		log.push(
			`reconnected:${(await a.store.from<CacheRow>('items').toArray()).some((r) => r.name === 'remote-auto')}`
		)
		// Leader failover: stop A, B takes over and syncs on the next trigger.
		a.stop()
		for (let i = 0; i < 100 && !b.handle.isLeader; i++) await new Promise((r) => setTimeout(r, 0))
		log.push(`failoverLeaderB:${b.handle.isLeader}`)
		;(globalThis as unknown as { __remoteMutate: (name: string) => void }).__remoteMutate(
			'remote-failover'
		)
		b.fire('online')
		for (
			let i = 0;
			i < 50 &&
			!(await b.store.from<CacheRow>('items').toArray()).some((r) => r.name === 'remote-failover');
			i++
		) {
			await b.handle.whenIdle()
			await new Promise((r) => setTimeout(r, 0))
		}
		log.push(
			`failoverSynced:${(await b.store.from<CacheRow>('items').toArray()).some((r) => r.name === 'remote-failover')}`
		)
		// Conflict barrier: local edit vs remote edit stops auto-push.
		const rowId = (await b.store.from<CacheRow>('items').toArray())[0]?.id
		await b.store.from<CacheRow>('items').update({ id: rowId }, { name: 'local-auto' })
		;(globalThis as unknown as { __remoteMutate: (name: string) => void }).__remoteMutate(
			'remote-conflict'
		)
		b.fire('online')
		for (let i = 0; i < 80 && !(await b.store.getStatus()).conflictPending; i++) {
			await b.handle.whenIdle()
			await new Promise((r) => setTimeout(r, 0))
		}
		const remoteCount = remoteRows.filter((r) => r.name === 'local-auto').length
		log.push(`conflictPending:${(await b.store.getStatus()).conflictPending}`)
		log.push(`conflictNotPushed:${remoteCount === 0}`)
		await b.store.resolve([{ table: 'items', key: rowId as number, choice: 'remote' }])
		log.push(`conflictCleared:${!(await b.store.getStatus()).conflictPending}`)
		// Status + reset surface.
		await b.store.from<CacheRow>('items').insert([{ id: 0, name: 'to-reset' }])
		log.push(`pendingBeforeReset:${(await b.store.getStatus()).pendingCount}`)
		await b.store.resetPartition()
		log.push(`pendingAfterReset:${(await b.store.getStatus()).pendingCount}`)
		b.stop()
	} finally {
		for (const t of tabs) t.stop()
	}
	return log
}
