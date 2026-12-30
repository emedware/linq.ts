import { expect } from 'chai'
import { PostgrestQueryable } from '../src/index'
import { makeProvider, type User } from './helpers'

describe('postgrest: README setup example', () => {
	it('documented snippet typechecks and runs', async () => {
		const { provider, fake } = makeProvider()
		const rows = await provider
			.from<User>('users')
			.where((u) => u.age > 25)
			.orderBy((u) => u.age)
			.select((u) => ({ name: u.name, age: u.age }))
			.toArray()
		expect(rows).to.deep.equal([
			{ name: 'David', age: 28 },
			{ name: 'Bob', age: 30 },
			{ name: 'Charlie', age: 35 },
		])
		// Deferred inspection: no requests until a terminal.
		const q = provider
			.from<User>('users')
			.where((u) => u.age > 25)
			.skip(5)
			.take(10)
		const before = fake.requests.length
		if (!(q instanceof PostgrestQueryable)) throw new Error('Expected a PostgREST query')
		q.toRequestPlan()
		expect(fake.requests.length).to.equal(before)
	})
})
