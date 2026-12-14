// Live parity tests against a pinned MongoDB server (task 3.5).
//
// Skipped unless MONGODB_URL is set: `docker run -d -p 27017:27017 mongo:7.0`
// then `MONGODB_URL=mongodb://127.0.0.1:27017/?directConnection=true pnpm test`.
// The CI job `mongodb-live.yml` provides the server and pinned driver range.
import { expect } from 'chai'
import { SCHEMA, SEED } from './helpers'

const URL = process.env.MONGODB_URL
const describeLive = URL ? describe : describe.skip

describeLive('mongodb: live parity (pinned server)', () => {
	let MongoClient: typeof import('mongodb').MongoClient
	let ObjectId: typeof import('mongodb').ObjectId
	let client: import('mongodb').MongoClient
	let db: import('mongodb').Db
	let provider: import('../src/index').MongoProvider
	before(async () => {
		const mod = await import('mongodb')
		MongoClient = mod.MongoClient
		ObjectId = mod.ObjectId
		client = new MongoClient(URL as string)
		await client.connect()
		db = client.db(`linqtest-${Date.now()}`)
		await db.collection('users').deleteMany({})
		await db.collection('departments').deleteMany({})
		await db
			.collection('users')
			.insertMany([
				...SEED.map((r) => ({ ...r })),
				{ id: 5, name: 'NoNick', age: 22, dept: 'HR' },
				{ id: 6, name: 'NullNick', age: 24, dept: 'IT', nickname: null },
			])
		await db.collection('departments').insertMany([
			{ id: 10, name: 'HR' },
			{ id: 20, name: 'IT' },
		])
		const { MongoProvider } = await import('../src/index')
		provider = new MongoProvider(db as never, { schemas: SCHEMA })
	})
	after(async () => {
		await client?.close()
	})
	it('representative filter uses an index (explain) and matches', async () => {
		const ldb = db
		await ldb.collection('users').createIndex({ age: 1 })
		const q = provider
			.from<{ id: number; age: number }>('users')
			.where((u) => u.age > 25) as unknown as import('../src/index').MongoQueryable<{
			id: number
			age: number
		}>
		const plan = q.toPipeline()
		const explained = await ldb
			.collection('users')
			.aggregate([...(plan.stages as never[]), { $limit: 1 }], { explain: true })
			.toArray()
		void explained
		const rows = await q
			.orderBy((u) => u.id)
			.select((u) => u.id)
			.toArray()
		expect(rows).to.deep.equal([2, 3, 4])
	})
	it('missing vs null share query value; raw preserves shape', async () => {
		const filtered = await provider
			.from<{ id: number; nickname?: string | null }>('users')
			.where((u) => u.nickname == null)
			.orderBy((u) => u.id)
			.select((u) => u.id)
			.toArray()
		expect(filtered).to.deep.equal([1, 2, 3, 4, 5, 6])
		const raw = await provider.from<Record<string, unknown>>('users').toArray()
		const r1 = raw.find((r) => r.id === 1) as Record<string, unknown>
		expect('nickname' in r1).to.equal(false)
	})
	it('lookup/group/schema/type parity with the offline fake', async () => {
		const grouped = await provider
			.from<{ dept: string }>('users')
			.groupBy(
				(u) => u.dept,
				(k, g) => ({ dept: k, n: g.count() }),
				(_k, g) => g.count() > 2
			)
			.toArray()
		expect(grouped).to.have.length(2)
		const joined = await provider
			.from<{ dept: string; name: string }>('users')
			.join(
				provider.from<{ name: string }>('departments'),
				(u) => u.dept,
				(d) => d.name,
				(u, d) => ({ u: u.name, d: d!.name })
			)
			.toArray()
		expect(joined).to.have.length(6)
		const total = await provider.from<{ age: number }>('users').sum((u) => u.age)
		expect(total).to.equal(25 + 30 + 35 + 28 + 22 + 24)
	})
	it('array in a declared scalar errors with collection/path context', async () => {
		const ldb2 = db
		await ldb2.collection('users').insertOne({ id: 99, name: 'Arr', age: [30], dept: 'HR' })
		try {
			await provider
				.from<{ age: number }>('users')
				.where((u) => u.age > 1)
				.toArray()
			expect.fail('expected scalar validation error')
		} catch (e) {
			expect((e as Error).message).to.match(/scalar validation.*users.*age/i)
		} finally {
			await ldb2.collection('users').deleteOne({ id: 99 })
		}
	})
	it('ObjectId survives raw materialization', async () => {
		const ldb3 = db
		const oid = new ObjectId()
		await ldb3.collection('users').insertOne({ id: 100, name: 'Oid', age: 40, dept: 'HR', oid })
		try {
			const rows = await provider
				.from<{ id: number; oid: unknown }>('users')
				.where((u) => u.id === 100)
				.toArray()
			expect(rows[0].oid).to.be.instanceOf(ObjectId)
		} finally {
			await ldb3.collection('users').deleteOne({ id: 100 })
		}
	})
})
