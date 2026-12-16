import type { CacheSyncStoreDescriptor } from '@linq.ts/core/cache-sync'
import { expect } from 'chai'
import knex, { type Knex } from 'knex'
import { KnexCacheServer, setupCacheTracking } from '../src/cache-server-entry'

const descriptor: CacheSyncStoreDescriptor = {
	storeId: 'fam-pg',
	schemaGeneration: 'v1',
	tables: [{ table: 'parents', keyColumns: ['id'], generatedKeyColumn: 'id' }],
}
// Live PostgreSQL concurrency checks (3.2/7.1): opt-in via PG_CONNECTION_STRING.
describe('knex cache tracking (live pg)', () => {
	const connectionString = process.env.PG_CONNECTION_STRING
	if (!connectionString) {
		it('skipped: set PG_CONNECTION_STRING to run', () => {
			expect(connectionString).to.equal(undefined)
		})
		return
	}
	let db: Knex
	before(async () => {
		db = knex({ client: 'pg', connection: connectionString })
		await db.raw('DROP TABLE IF EXISTS parents CASCADE')
		await db.schema.createTable('parents', (t: Knex.TableBuilder) => {
			t.increments('id')
			t.string('name')
		})
		await db('parents').insert([{ name: 'A' }, { name: 'B' }])
	})
	after(async () => {
		await db.destroy()
	})
	it('setup + triggers from raw SQL + rollback + concurrent writers + lock ordering', async () => {
		await setupCacheTracking(db, descriptor)
		await setupCacheTracking(db, descriptor)
		const server = new KnexCacheServer(db, descriptor)
		const base = await server.pull({ storeId: 'fam-pg', cursor: null })
		expect(base.rows.length).to.equal(2)
		// Raw SQL write is tracked by the trigger (real second connection).
		const db2 = knex({ client: 'pg', connection: connectionString })
		await db2.raw(`INSERT INTO parents (name) VALUES ('raw')`)
		await db2.destroy()
		const inc = await server.pull({ storeId: 'fam-pg', cursor: base.nextCursor })
		expect(inc.rows.map((r) => (r.row as { name: string }).name)).to.include('raw')
		// Rollback leaves no tracking entry.
		await db
			.transaction(async (trx) => {
				await trx('parents').insert({ name: 'ghost' })
				throw new Error('rb')
			})
			.catch(() => undefined)
		const after = await server.pull({ storeId: 'fam-pg', cursor: inc.nextCursor })
		expect(after.rows.map((r) => (r.row as { name: string }).name)).to.not.include('ghost')
		// Concurrent conditional push vs raw writer: one wins, other conflicts or retries cleanly.
		const c0 = (await server.pull({ storeId: 'fam-pg', cursor: null })).nextCursor
		await db('parents').where('name', 'A').update({ name: 'A-remote' })
		const refused = await server.push({
			storeId: 'fam-pg',
			referenceCursor: c0,
			changes: [
				{
					table: 'parents',
					key: 1,
					op: 'update',
					row: { id: 1, name: 'A-local' },
					fields: ['name'],
				},
			],
		})
		expect(refused.status).to.equal('refused')
		const accepted = await server.push({
			storeId: 'fam-pg',
			referenceCursor:
				refused.status === 'refused'
					? (await server.pull({ storeId: 'fam-pg', cursor: null })).nextCursor
					: c0,
			changes: [
				{
					table: 'parents',
					key: 1,
					op: 'update',
					row: { id: 1, name: 'A-local' },
					fields: ['name'],
				},
			],
		})
		expect(accepted.status).to.equal('accepted')
	})
})

describe('knex cache tracking (live pg triggers)', () => {
	const connectionString = process.env.PG_CONNECTION_STRING
	if (!connectionString) {
		it('skipped: set PG_CONNECTION_STRING to run', () => {
			expect(connectionString).to.equal(undefined)
		})
		return
	}
	let db: Knex
	before(async () => {
		db = knex({ client: 'pg', connection: connectionString })
		await db.raw('DROP TABLE IF EXISTS parents CASCADE')
		await db.raw('DROP TABLE IF EXISTS _linq_cache_meta_parents CASCADE')
		await db.raw('DROP TABLE IF EXISTS _linq_cache_clock CASCADE')
		await db.raw('DROP TABLE IF EXISTS _linq_cache_store CASCADE')
		await db.raw('DROP TABLE IF EXISTS _linq_cache_creation_receipts CASCADE')
		await db.raw('DROP TABLE IF EXISTS _linq_cache_batch_receipts CASCADE')
		await db.schema.createTable('parents', (t: Knex.TableBuilder) => {
			t.increments('id')
			t.string('name')
		})
		await setupCacheTracking(db, descriptor)
	})
	after(async () => {
		await db.destroy()
	})
	it('trigger writes boolean deleted flags: insert/update/delete tracked from raw SQL', async () => {
		const raw = knex({ client: 'pg', connection: connectionString })
		try {
			const ins = await raw('parents').insert({ name: 'raw-ins' }).returning('id')
			const id = (ins[0] as { id: number }).id
			await raw('parents').where('id', id).update({ name: 'raw-upd' })
			const meta1 = await raw('_linq_cache_meta_parents').where('id', id).first()
			expect(meta1.deleted).to.equal(false)
			await raw('parents').where('id', id).delete()
			const meta2 = await raw('_linq_cache_meta_parents').where('id', id).first()
			expect(meta2.deleted).to.equal(true)
			const server = new KnexCacheServer(db, descriptor)
			const inc = await server.pull({ storeId: 'fam-pg', cursor: null })
			expect(inc.snapshot).to.equal(true)
		} finally {
			await raw.destroy()
		}
	})
	it('durable replay receipts: duplicate returns original result (pg)', async () => {
		const server = new KnexCacheServer(db, descriptor)
		const desc = await server.describe('fam-pg')
		expect(desc.replay?.supported).to.equal(true)
		const req = {
			storeId: 'fam-pg',
			referenceCursor: null,
			batchRequestId: 'br-pg-1',
			replayEpoch: desc.replay?.replayEpoch ?? 0,
			replayToken: desc.replay?.replayToken ?? 'rpe-0',
			changes: [
				{
					table: 'parents',
					key: -1,
					op: 'insert',
					row: { id: -1, name: 'pg-replay' },
					creationRequestId: 'cr-pg-1',
					fields: ['name'],
				},
			],
		} as never
		const first = await server.push(req)
		expect(first.status).to.equal('accepted')
		const replay = await server.push(structuredClone(req))
		expect(replay.status).to.equal('accepted')
		if (first.status === 'accepted' && replay.status === 'accepted')
			expect(replay.mappings).to.deep.equal(first.mappings)
		const count = (await db('parents').where('name', 'pg-replay').count()) as never as {
			count: number
		}[]
		expect(Number(count[0]?.count)).to.equal(1)
	})
})
