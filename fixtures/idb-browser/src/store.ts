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
