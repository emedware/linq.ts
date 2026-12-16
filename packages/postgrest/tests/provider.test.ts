import { expect } from 'chai'
import { PostgrestProvider } from '../src/index'
import { makeProvider, type User } from './helpers'

describe('postgrest: deferred roots and read-only boundaries', () => {
	it('composition and inspection send zero fetches; materialization reads anew', async () => {
		const { provider, fake } = makeProvider()
		const q = provider
			.from<User>('users')
			.where((u) => u.age > 25)
			.orderBy((u) => u.age)
		expect(fake.requests.length).to.equal(0)
		void (q as unknown as import('../src/index').PostgrestQueryable<User>).toRequestPlan()
		expect(fake.requests.length).to.equal(0)
		const first = await q.toArray()
		expect(first.map((u) => u.name)).to.deep.equal(['David', 'Bob', 'Charlie'])
		expect(fake.requests.length).to.be.above(0)
		const before = fake.requests.length
		const second = await q.toArray()
		expect(second).to.deep.equal(first)
		expect(fake.requests.length).to.be.above(before)
	})

	it('exposes no writable roots or transaction use', () => {
		const { provider } = makeProvider()
		expect((provider as unknown as Record<string, unknown>).table).to.equal(undefined)
		expect(provider.from).to.be.a('function')
	})

	it('beginTransaction rejects as read-only', async () => {
		const { provider } = makeProvider()
		let err: Error | undefined
		try {
			await provider.beginTransaction()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.include('read-only')
	})

	it('empty() returns no rows without requests', async () => {
		const { provider, fake } = makeProvider()
		const rows = await provider.empty<User>().toArray()
		expect(rows).to.deep.equal([])
		expect(fake.requests.length).to.equal(0)
	})

	it('requires a baseUrl', () => {
		expect(() => new PostgrestProvider({} as never)).to.throw(/baseUrl/)
	})

	it('rejects resource names with path/query fragments', () => {
		const { provider } = makeProvider()
		expect(() => provider.from<User>('users?select=*')).to.throw(/plain exposed resource/)
		expect(() => provider.from<User>('a/b')).to.throw(/plain exposed resource/)
	})

	it('take(0) executes locally without requests', async () => {
		const { provider, fake } = makeProvider()
		const rows = await provider.from<User>('users').take(0).toArray()
		expect(rows).to.deep.equal([])
		expect(fake.requests.length).to.equal(0)
	})

	it('binding snapshots freeze values at composition', async () => {
		const { provider, fake } = makeProvider()
		let threshold = 25
		const q = provider
			.from<User>('users')
			.bind({ threshold })
			.where((u) => u.age > threshold)
		threshold = 100
		const rows = await q.toArray()
		// Frozen at threshold=25: Bob(30), Charlie(35), David(28). Alice(25) excluded.
		expect(rows.map((u) => u.name).sort()).to.deep.equal(['Bob', 'Charlie', 'David'])
		expect(fake.requests.length).to.be.above(0)
	})
})
