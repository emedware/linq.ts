import { expect } from 'chai'
import { FakeDb } from '../src/fake'
import { MongoProvider, type MongoQueryable } from '../src/index'

describe('mongodb: README setup example', () => {
	it('documented snippet typechecks and runs', async () => {
		const db = new FakeDb({
			users: [
				{ id: 1, name: 'Ada', age: 36, dept: 'IT' },
				{ id: 2, name: 'Bo', age: 41, dept: 'HR' },
			],
		})
		const provider = new MongoProvider(db as never, {
			schemas: {
				users: {
					id: { kind: 'number' },
					name: { kind: 'string' },
					age: { kind: 'number' },
					dept: { kind: 'string' },
				},
			},
		})
		interface User {
			id: number
			name: string
			age: number
			dept: string
		}
		const rows = await provider
			.from<User>('users')
			.where((u) => u.age > 25)
			.orderBy((u) => u.age)
			.select((u) => ({ name: u.name, age: u.age }))
			.toArray()
		expect(rows).to.deep.equal([
			{ name: 'Ada', age: 36 },
			{ name: 'Bo', age: 41 },
		])
		// Deferred inspection: no commands until a terminal.
		const q = provider
			.from<User>('users')
			.where((u) => u.age > 25)
			.take(10) as unknown as MongoQueryable<User>
		const before = db.seen.length
		void q.toPipeline()
		expect(db.seen.length).to.equal(before)
	})
})
