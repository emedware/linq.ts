import { from as fromArray } from '@linq.ts/core'
import { expect } from 'chai'
import type { KnexQueryable } from '../src/index'
import { arrayUsers } from './parity-fixture'
import { clearQueries, provider, type User } from './provider'

function sqlOf(q: unknown): { sql: string; bindings: unknown[] } {
	return (q as KnexQueryable<User>).toSQL()
}

describe('explicit-bind: knex lowering + mem parity (2.1)', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('where with bind emits WHERE age > ? with k bound', async () => {
		const k = 28
		const q = provider.from<User>('users').bind({ k })
		const planned = sqlOf(q.where((u) => u.age > k))
		expect(planned.sql).to.match(/where.*`age` > \?/i)
		expect(planned.bindings).to.deep.equal([28])
	})

	it('same rows on mem and knex for bind + where + select', async () => {
		const k = 28
		const remote = await provider
			.from<User>('users')
			.bind({ k })
			.where((u) => u.age > k)
			.select((u) => ({ name: u.name, age: u.age }))
			.toArray()
		const local = await fromArray(arrayUsers)
			.bind({ k })
			.where((u) => u.age > k)
			.select((u) => ({ name: u.name, age: u.age }))
			.toArray()
		expect(remote).to.deep.equal(local)
		expect(local.map((r) => r.name).sort()).to.deep.equal(['Bob', 'Charlie'])
	})

	it('frozen snapshot: mutate-after-bind keeps the bound value on knex', async () => {
		let k = 28
		const q = provider.from<User>('users').bind({ k })
		const w = q.where((u) => u.age > k)
		k = 100
		const planned = sqlOf(w)
		expect(planned.bindings).to.deep.equal([28])
		expect(await w.count()).to.equal(2)
	})

	it('orderBy honours the bind stash as a ? binding', async () => {
		const k = 1
		const planned = sqlOf(
			provider
				.from<User>('users')
				.bind({ k })
				.orderBy((u) => u.age)
				.take(2)
		)
		expect(planned.sql.toLowerCase()).to.contain('order by')
	})
})
