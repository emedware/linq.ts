import type { CacheSyncPushRequest, CacheSyncStoreDescriptor } from '@linq.ts/core/cache-sync'
import { expect } from 'chai'
import knex, { type Knex } from 'knex'
import { KnexCacheServer, setupCacheTracking } from '../src/cache-server-entry'

const descriptor: CacheSyncStoreDescriptor = {
	storeId: 'fam',
	schemaGeneration: 'v1',
	tables: [{ table: 'parents', keyColumns: ['id'], generatedKeyColumn: 'id' }],
}
async function makeServer() {
	const db = knex({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
	})
	await db.schema.createTable('parents', (t: Knex.TableBuilder) => {
		t.increments('id')
		t.string('name')
	})
	await setupCacheTracking(db, descriptor)
	return { db, server: new KnexCacheServer(db, descriptor) }
}
const insertReq = (batchRequestId: string, name = 'A'): CacheSyncPushRequest => ({
	storeId: 'fam',
	referenceCursor: null,
	batchRequestId,
	replayEpoch: 0,
	replayToken: 'rpe-0',
	changes: [
		{
			table: 'parents',
			key: -1,
			op: 'insert',
			row: { id: -1, name },
			creationRequestId: 'cr-1',
			fields: ['name'],
		},
	],
})
describe('knex cache replay receipts (3.1-3.3, sqlite)', () => {
	it('advertises replay capability in describe', async () => {
		const { db, server } = await makeServer()
		const d = await server.describe('fam')
		expect(d.replay?.supported).to.equal(true)
		expect(d.replay?.replayEpoch).to.equal(0)
		await db.destroy()
	})
	it('duplicate accepted request returns original result, no duplicate effect; mappings/cursor retained after later edits', async () => {
		const { db, server } = await makeServer()
		const req = insertReq('br-1')
		const first = await server.push(req)
		expect(first.status).to.equal('accepted')
		if (first.status !== 'accepted') throw new Error('expected accepted')
		const firstMapping = first.mappings[0]
		expect(firstMapping?.serverKey).to.be.a('number')
		// Later remote edit must not change the replayed historical result.
		await db('parents')
			.where('id', firstMapping?.serverKey as number)
			.update({ name: 'edited-later' })
		const replay = await server.push(req)
		expect(replay.status).to.equal('accepted')
		if (replay.status !== 'accepted') throw new Error('expected accepted replay')
		expect(replay.nextCursor).to.equal(first.nextCursor)
		expect(replay.mappings[0]?.serverKey).to.equal(firstMapping?.serverKey)
		expect(replay.acceptedRows[0]?.row.name).to.equal('A')
		expect(Number(((await db('parents').count()) as any)[0]['count(*)'])).to.equal(1)
		await db.destroy()
	})
	it('concurrent identical requests converge on one result', async () => {
		const { db, server } = await makeServer()
		const req = insertReq('br-c')
		const [a] = await Promise.allSettled([
			server.push(structuredClone(req)),
			server.push(structuredClone(req)),
		])
		expect(a.status).to.equal('fulfilled')
		const aVal = a.status === 'fulfilled' ? a.value : null
		expect(aVal?.status).to.equal('accepted')
		// One row only, regardless of which twin committed.
		expect(Number(((await db('parents').count()) as any)[0]['count(*)'])).to.equal(1)
		await db.destroy()
	})
	it('same ID different payload rejects without mutation; refused request replays its refusal', async () => {
		const { db, server } = await makeServer()
		const ok = await server.push(insertReq('br-2', 'B'))
		expect(ok.status).to.equal('accepted')
		let msg = ''
		try {
			await server.push(insertReq('br-2', 'DIFFERENT'))
		} catch (e) {
			msg = (e as Error).message
		}
		expect(msg).to.contain('incompatible reuse')
		expect(Number(((await db('parents').count()) as any)[0]['count(*)'])).to.equal(1)
		// Refusal: update of a remotely-changed row.
		const pull = await server.pull({ storeId: 'fam', cursor: null })
		await db('parents').where('name', 'B').update({ name: 'B-remote' })
		const refuseReq: CacheSyncPushRequest = {
			storeId: 'fam',
			referenceCursor: pull.nextCursor,
			batchRequestId: 'br-3',
			replayEpoch: 0,
			replayToken: 'rpe-0',
			changes: [
				{
					table: 'parents',
					key: 1,
					op: 'update',
					row: { id: 1, name: 'B-local' },
					fields: ['name'],
				},
			],
		}
		const refused = await server.push(refuseReq)
		expect(refused.status).to.equal('refused')
		const refusedAgain = await server.push(structuredClone(refuseReq))
		expect(refusedAgain.status).to.equal('refused')
		if (refused.status === 'refused' && refusedAgain.status === 'refused')
			expect(refusedAgain.conflicts).to.deep.equal(refused.conflicts)
		await db.destroy()
	})
	it('expired replay epoch rejects as expired (never re-executed); valid-window receipts survive cleanup', async () => {
		const { db, server } = await makeServer()
		const req = insertReq('br-old')
		expect((await server.push(req)).status).to.equal('accepted')
		// Advance retention twice -> replay epoch 2; epoch-0 request is expired.
		await db('parents').insert([{ name: 'x1' }, { name: 'x2' }])
		await server.maintain({ retentionEpoch: 0, oldestCursorBoundary: 0, retainOps: 1 })
		await db('parents').insert([{ name: 'x3' }, { name: 'x4' }])
		const maintained = await server.maintain({
			retentionEpoch: 1,
			oldestCursorBoundary: 0,
			retainOps: 1,
		})
		expect(maintained.retentionEpoch).to.be.greaterThan(0)
		let msg = ''
		try {
			await server.push(req)
		} catch (e) {
			msg = (e as Error).message
		}
		expect(msg).to.contain('replay expired')
		// A fresh request under the current epoch works and its receipt survives a no-op maintain.
		const desc = await server.describe('fam')
		const freshReq = insertReq('br-fresh', 'FRESH')
		freshReq.changes = [
			{
				...freshReq.changes[0]!,
				key: -2,
				row: { id: -2, name: 'FRESH' },
				creationRequestId: 'cr-fresh',
			},
		]
		const fresh: CacheSyncPushRequest = {
			...freshReq,
			replayEpoch: desc.replay?.replayEpoch,
			replayToken: desc.replay?.replayToken,
		}
		expect((await server.push(fresh)).status).to.equal('accepted')
		await server.maintain({ retentionEpoch: 2, oldestCursorBoundary: 0, retainOps: 100000 })
		expect((await server.push(fresh)).status).to.equal('accepted')
		expect(
			Number(((await db('parents').where('name', 'FRESH').count()) as any)[0]['count(*)'])
		).to.equal(1)
		await db.destroy()
	})
	it('revoked authorization cannot retrieve a historic result', async () => {
		const { db } = await makeServer()
		await db.destroy()
		const { db: db2, server: s2 } = await makeServer()
		const denied = new KnexCacheServer(db2, descriptor, { authorize: () => false })
		const req = insertReq('br-auth')
		expect((await s2.push(req)).status).to.equal('accepted')
		let msg = ''
		try {
			await denied.push(req)
		} catch (e) {
			msg = (e as Error).message
		}
		expect(msg).to.contain('authorization')
		await db2.destroy()
	})
})

describe('knex cache replay review regressions (F3/F4)', () => {
	it('F3: legacy _linq_cache_store without replay_epoch migrates; maintain() works', async () => {
		const db = knex({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
		})
		await db.schema.createTable('parents', (t: Knex.TableBuilder) => {
			t.increments('id')
			t.string('name')
		})
		await setupCacheTracking(db, descriptor)
		// Simulate a pre-replay install: drop the column by recreating the table.
		await db.raw(
			`ALTER TABLE _linq_cache_store RENAME TO _linq_cache_store_new; CREATE TABLE _linq_cache_store (store_id TEXT PRIMARY KEY, schema_generation TEXT NOT NULL, retention_epoch INTEGER NOT NULL DEFAULT 0, oldest_boundary INTEGER NOT NULL DEFAULT 0, installed_at TEXT); INSERT INTO _linq_cache_store SELECT store_id, schema_generation, retention_epoch, oldest_boundary, installed_at FROM _linq_cache_store_new; DROP TABLE _linq_cache_store_new;`
		)
		const cols = ((await db.raw(`PRAGMA table_info(_linq_cache_store)`)) as { name: string }[]).map(
			(r) => r.name
		)
		expect(cols).to.not.include('replay_epoch')
		// Re-running setup migrates the column in place.
		await setupCacheTracking(db, descriptor)
		const cols2 = (
			(await db.raw(`PRAGMA table_info(_linq_cache_store)`)) as { name: string }[]
		).map((r) => r.name)
		expect(cols2).to.include('replay_epoch')
		const server = new KnexCacheServer(db, descriptor)
		await db('parents').insert([{ name: 'a' }, { name: 'b' }])
		const maint = await server.maintain({
			retentionEpoch: 0,
			oldestCursorBoundary: 0,
			retainOps: 1,
		})
		expect(maint.oldestCursorBoundary).to.be.greaterThan(0)
		await db.destroy()
	})
	it('F4: retained-window receipts still replay; token mismatch rejected; window advertised', async () => {
		const { db, server } = await makeServer()
		const wide = new KnexCacheServer(db, descriptor, { retention: { retainReplayEpochs: 2 } })
		const req = insertReq('br-a')
		expect((await wide.push(req)).status).to.equal('accepted')
		// Advance epoch once: epoch-0 receipt is within a 2-epoch window.
		await db('parents').insert([{ name: 'x1' }, { name: 'x2' }])
		await wide.maintain({
			retentionEpoch: 0,
			oldestCursorBoundary: 0,
			retainOps: 1,
			retainReplayEpochs: 2,
		})
		const desc = await wide.describe('fam')
		expect(desc.replay?.windowEpochs).to.equal(2)
		expect(desc.replay?.replayEpoch).to.equal(1)
		// Epoch 0 >= 1 - 2 + 1 = 0 -> still accepted (receipt retained).
		const replayed = await wide.push(req)
		expect(replayed.status).to.equal('accepted')
		// Token mismatch rejected.
		let msg = ''
		try {
			await wide.push({ ...insertReq('br-bad', 'BAD'), replayToken: 'rpe-999' })
		} catch (e) {
			msg = (e as Error).message
		}
		expect(msg).to.contain('replay token')
		expect(
			Number(
				(
					(await db('parents').where('name', 'BAD').count()) as never as { 'count(*)': number }[]
				)[0]?.['count(*)']
			)
		).to.equal(0)
		await db.destroy()
		void server
	})
})
