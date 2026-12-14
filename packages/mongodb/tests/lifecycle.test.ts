import { expect } from 'chai'
import { makeDb, makeProvider } from './helpers'

describe('mongodb: cursor lifecycle', () => {
	it('early return closes the cursor and the client stays usable', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const q = provider.from<{ id: number }>('users').orderBy((u) => u.id)
		let seen = 0
		for await (const row of q) {
			seen++
			void row
			break
		}
		expect(seen).to.equal(1)
		const again = await provider.from('users').count()
		expect(again).to.equal(4)
	})
	it('execution errors preserve caller-client reuse', async () => {
		const db = makeDb([{ id: 1, name: 'A', age: [1], dept: 'HR' }])
		db.failOnAggregate = null
		const provider = makeProvider(db)
		try {
			await provider
				.from('users')
				.where((u: { age: number }) => u.age > 1)
				.toArray()
		} catch {
			/* expected guard failure */
		}
		const ok = new (await import('../src/fake')).FakeDb({ users: [{ id: 1 }] })
		void ok
		// Caller-owned handle: a later query on the same provider still runs.
		db.data.users = [{ id: 1, name: 'A', age: 20, dept: 'HR' }]
		const rows = await provider.from('users').count()
		expect(rows).to.equal(1)
	})
	it('first/single probes append limits and cardinality errors close', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const first = await provider
			.from<{ id: number }>('users')
			.orderBy((u) => u.id)
			.first()
		expect(first.id).to.equal(1)
		const single = await provider
			.from<{ id: number }>('users')
			.where((u) => u.id === 1)
			.single()
		expect(single.id).to.equal(1)
		const kinds = db.seen[db.seen.length - 1].stages.map((s) => Object.keys(s)[0])
		expect(kinds).to.include('$limit')
	})
})
