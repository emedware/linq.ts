import { createFetchCacheTransport } from '@linq.ts/core/cache-http'
import type { CacheSyncStoreDescriptor } from '@linq.ts/core/cache-sync'
import { expect } from 'chai'
import knex, { type Knex } from 'knex'
import { describeCacheStore, KnexCacheServer, setupCacheTracking } from '../src/cache-server-entry'

describe('knex cache entrypoints (2.1): canonical cache-server + fetch client', () => {
	it('published API is available from canonical ./cache-server and deprecated ./cache alias', async () => {
		const canonical = await import('../src/cache-server-entry')
		const alias = await import('../src/cache-entry')
		for (const name of [
			'setupCacheTracking',
			'KnexCacheServer',
			'createKnexCacheServer',
			'describeCacheStore',
			'createCacheHttpHandlers',
			'handleCacheHttpRequest',
		] as const) {
			expect(typeof (canonical as Record<string, unknown>)[name], `cache-server ${name}`).to.equal(
				'function'
			)
			expect((alias as Record<string, unknown>)[name], `./cache alias ${name}`).to.equal(
				(canonical as Record<string, unknown>)[name]
			)
		}
		// The fetch client lives in core, never in the server-only Knex entries.
		expect('createFetchCacheTransport' in canonical).to.equal(false)
		expect('createFetchCacheTransport' in alias).to.equal(false)
		expect(typeof createFetchCacheTransport).to.equal('function')
	})
})

interface Parent {
	id: number
	name: string
}
const descriptor: CacheSyncStoreDescriptor = {
	storeId: 'fam',
	schemaGeneration: 'v1',
	tables: [
		{ table: 'parents', keyColumns: ['id'], generatedKeyColumn: 'id' },
		{
			table: 'children',
			keyColumns: ['id'],
			generatedKeyColumn: 'id',
			foreignKeys: [
				{ columns: ['parentId'], referencesTable: 'parents', referencesColumns: ['id'] },
			],
		},
	],
}
describe('knex cache tracking + server sync (sqlite)', () => {
	let db: Knex
	before(async () => {
		db = knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
		await db.raw('PRAGMA foreign_keys = ON')
		await db.schema.createTable('parents', (t: Knex.TableBuilder) => {
			t.increments('id')
			t.string('name')
		})
		await db.schema.createTable('children', (t: Knex.TableBuilder) => {
			t.increments('id')
			t.integer('parentId').notNullable().references('id').inTable('parents')
			t.string('label')
		})
		await db('parents').insert([{ name: 'P1' }, { name: 'P2' }])
	})
	after(async () => {
		await db.destroy()
	})
	it('setup idempotent + bootstrap + external tracking + rollback', async () => {
		expect((await describeCacheStore(db, descriptor)).cacheable).to.equal(false)
		await setupCacheTracking(db, descriptor)
		await setupCacheTracking(db, descriptor)
		expect((await describeCacheStore(db, descriptor)).cacheable).to.equal(true)
		const server = new KnexCacheServer(db, descriptor)
		const pull = await server.pull({ storeId: 'fam', cursor: null })
		expect(pull.snapshot).to.equal(true)
		expect(pull.rows.length).to.equal(2)
		await db('parents').insert({ name: 'P3' })
		await db('parents').where('name', 'P1').update({ name: 'P1x' })
		await db('parents').where('name', 'P2').delete()
		const inc = await server.pull({ storeId: 'fam', cursor: pull.nextCursor })
		expect(inc.rows.map((r) => (r.row as unknown as Parent).name)).to.include('P3')
		expect(inc.rows.map((r) => (r.row as unknown as Parent).name)).to.include('P1x')
		expect(inc.deletedKeys.map((d) => d.key)).to.include(2)
		const base2 = await server.pull({ storeId: 'fam', cursor: null })
		await db
			.transaction(async (trx) => {
				await trx('parents').insert({ name: 'ghost' })
				throw new Error('rb')
			})
			.catch(() => undefined)
		const inc2 = await server.pull({ storeId: 'fam', cursor: base2.nextCursor })
		expect(inc2.rows.map((r) => (r.row as unknown as Parent).name)).to.not.include('ghost')
	})
	it('maintenance expires cursors, pagination, cross-auth, bad setup', async () => {
		const server = new KnexCacheServer(db, descriptor, { authGeneration: 'alice' })
		const base = await server.pull({ storeId: 'fam', cursor: null })
		const other = new KnexCacheServer(db, descriptor, { authGeneration: 'bob' })
		let threw = ''
		try {
			await other.pull({ storeId: 'fam', cursor: base.nextCursor })
		} catch (e) {
			threw = String((e as Error).message)
		}
		expect(threw).to.contain('authorization')
		const paged = await server.pull({ storeId: 'fam', cursor: null, pageSize: 1 })
		expect(paged.rows.length).to.be.lessThanOrEqual(1)
		// Writes after `base` move the clock; retaining only the last op puts
		// the floor past base's boundary, so it expires.
		await db('parents').insert([{ name: 'later-1' }, { name: 'later-2' }])
		const maint = await server.maintain({
			retentionEpoch: 0,
			oldestCursorBoundary: 0,
			retainOps: 1,
		})
		expect(maint.oldestCursorBoundary).to.be.greaterThan(0)
		threw = ''
		try {
			await server.pull({ storeId: 'fam', cursor: base.nextCursor })
		} catch (e) {
			threw = String((e as Error).message)
		}
		expect(threw).to.contain('expired')
		expect((await server.pull({ storeId: 'fam', cursor: null })).snapshot).to.equal(true)
		const badKey: CacheSyncStoreDescriptor = {
			storeId: 'x',
			schemaGeneration: 'v1',
			tables: [{ table: 'parents', keyColumns: ['name'] }],
		}
		threw = ''
		try {
			await setupCacheTracking(db, badKey)
		} catch (e) {
			threw = String((e as Error).message)
		}
		expect(threw).to.contain('primary key')
		let dialectErr = ''
		try {
			await setupCacheTracking({ client: { dialect: 'mysql' } } as never, descriptor)
		} catch (e) {
			dialectErr = String((e as Error).message)
		}
		expect(dialectErr).to.contain('unsupported dialect')
	})
})
describe('knex cache push semantics', () => {
	let db2: Knex
	let server2: KnexCacheServer
	before(async () => {
		db2 = knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
		await db2.raw('PRAGMA foreign_keys = ON')
		await db2.schema.createTable('parents', (t: Knex.TableBuilder) => {
			t.increments('id')
			t.string('name')
		})
		await db2.schema.createTable('children', (t: Knex.TableBuilder) => {
			t.increments('id')
			t.integer('parentId').notNullable().references('id').inTable('parents')
			t.string('label')
		})
		await db2('parents').insert({ name: 'P1' })
		await setupCacheTracking(db2, descriptor)
		server2 = new KnexCacheServer(db2, descriptor)
	})
	after(async () => {
		await db2.destroy()
	})
	it('whole-batch conflict, desired-state no-op, FK remap, creation retry, absent delete', async () => {
		const base = await server2.pull({ storeId: 'fam', cursor: null })
		const cursor = base.nextCursor
		await db2('parents').where('id', 1).update({ name: 'remote-1' })
		const refused = await server2.push({
			storeId: 'fam',
			referenceCursor: cursor,
			changes: [
				{
					table: 'parents',
					key: 1,
					op: 'update',
					row: { id: 1, name: 'local-1' },
					fields: ['name'],
				},
				{
					table: 'children',
					key: -5,
					op: 'insert',
					row: { id: -5, parentId: -4, label: 'kid' },
					fields: ['parentId', 'label'],
					creationRequestId: 'cr-1',
				},
				{
					table: 'parents',
					key: -4,
					op: 'insert',
					row: { id: -4, name: 'newp' },
					fields: ['name'],
					creationRequestId: 'cr-2',
				},
			],
		})
		expect(refused.status).to.equal('refused')
		if (refused.status === 'refused')
			expect(refused.conflicts[0]?.remoteRow?.name).to.equal('remote-1')
		expect(Number(((await db2('children').count()) as any)[0]['count(*)'])).to.equal(0)
		const ok = await server2.push({
			storeId: 'fam',
			referenceCursor: cursor,
			changes: [
				{
					table: 'parents',
					key: 1,
					op: 'update',
					row: { id: 1, name: 'remote-1' },
					fields: ['name'],
				},
			],
		})
		if (ok.status !== 'accepted') expect.fail('accepted expected')
		expect(ok.affected).to.equal(0)
		const insChanges = [
			{
				table: 'children',
				key: -5,
				op: 'insert' as const,
				row: { id: -5, parentId: -4, label: 'kid' },
				fields: ['parentId', 'label'],
				creationRequestId: 'cr-1',
			},
			{
				table: 'parents',
				key: -4,
				op: 'insert' as const,
				row: { id: -4, name: 'newp' },
				fields: ['name'],
				creationRequestId: 'cr-2',
			},
		]
		const ins = await server2.push({
			storeId: 'fam',
			referenceCursor: ok.nextCursor,
			changes: insChanges,
		})
		if (ins.status !== 'accepted') expect.fail('accepted insert expected')
		const child = await db2('children').first()
		const parent = await db2('parents').where('name', 'newp').first()
		expect(child.parentId).to.equal(parent.id)
		const retry = await server2.push({
			storeId: 'fam',
			referenceCursor: cursor,
			changes: insChanges,
		})
		expect(retry.status).to.equal('accepted')
		expect(
			Number(((await db2('parents').where('name', 'newp').count()) as any)[0]['count(*)'])
		).to.equal(1)
		const bad = await server2.push({
			storeId: 'fam',
			referenceCursor: cursor,
			changes: [
				{
					table: 'parents',
					key: -9,
					op: 'insert',
					row: { id: -9, name: 'different' },
					fields: ['name'],
					creationRequestId: 'cr-2',
				},
			],
		})
		expect(bad.status).to.equal('refused')
		const cur = (await server2.pull({ storeId: 'fam', cursor: null })).nextCursor
		const del = await server2.push({
			storeId: 'fam',
			referenceCursor: cur,
			changes: [{ table: 'parents', key: 99999, op: 'delete' }],
		})
		if (del.status === 'accepted') expect(del.noOps[0]?.reason).to.equal('already-absent')
		else expect.fail('accepted delete expected')
	})
})

describe('knex cache review regressions', () => {
	let db: Knex
	let server: KnexCacheServer
	const desc: CacheSyncStoreDescriptor = {
		storeId: 'pgn',
		schemaGeneration: 'v1',
		tables: [{ table: 'items', keyColumns: ['id'], generatedKeyColumn: 'id' }],
	}
	before(async () => {
		db = knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
		await db.schema.createTable('items', (t: Knex.TableBuilder) => {
			t.increments('id')
			t.string('name')
		})
		await db('items').insert(Array.from({ length: 25 }, (_, i) => ({ name: `row-${i + 1}` })))
		await setupCacheTracking(db, desc)
		server = new KnexCacheServer(db, desc)
	})
	after(async () => {
		await db.destroy()
	})
	it('paginated bootstrap (25 rows, pageSize 10) loses no rows', async () => {
		const seen: number[] = []
		let pageCursor: string | undefined
		let guard = 0
		do {
			const page = await server.pull({ storeId: 'pgn', cursor: null, pageCursor, pageSize: 10 })
			for (const r of page.rows) seen.push((r.row as { id: number }).id)
			pageCursor = page.pageCursor
			if (++guard > 20) throw new Error('pagination did not terminate')
		} while (pageCursor)
		seen.sort((a, b) => a - b)
		expect(seen).to.deep.equal(Array.from({ length: 25 }, (_, i) => i + 1))
	})
	it('maintenance with no reclamation preserves live cursors; advancing floor expires only old ones', async () => {
		const base = await server.pull({ storeId: 'pgn', cursor: null })
		// retainOps huge: floor = boundary - huge = old floor, nothing reclaimed.
		const m1 = await server.maintain({
			retentionEpoch: 0,
			oldestCursorBoundary: 0,
			retainOps: 10_000_000,
		})
		expect(m1.oldestCursorBoundary).to.equal(0)
		const inc = await server.pull({ storeId: 'pgn', cursor: base.nextCursor })
		expect(inc.snapshot).to.equal(false)
		// Repeating maintenance still does not move the epoch.
		const m2 = await server.maintain({
			retentionEpoch: 0,
			oldestCursorBoundary: 0,
			retainOps: 10_000_000,
		})
		expect(m2.retentionEpoch).to.equal(m1.retentionEpoch)
		// Advancing the floor past the old cursor expires it: write more rows,
		// then retain only the last op so the floor passes base's boundary.
		await db('items').insert([{ name: 'x1' }, { name: 'x2' }])
		await server.maintain({ retentionEpoch: 0, oldestCursorBoundary: 0, retainOps: 1 })
		let msg = ''
		try {
			await server.pull({ storeId: 'pgn', cursor: base.nextCursor })
		} catch (e) {
			msg = String((e as Error).message)
		}
		expect(msg).to.contain('expired')
		// ...but a fresh cursor at/above the floor stays valid across a no-op run.
		const fresh = await server.pull({ storeId: 'pgn', cursor: null })
		await server.maintain({ retentionEpoch: 0, oldestCursorBoundary: 0, retainOps: 10_000_000 })
		expect((await server.pull({ storeId: 'pgn', cursor: fresh.nextCursor })).snapshot).to.equal(
			false
		)
	})
})
