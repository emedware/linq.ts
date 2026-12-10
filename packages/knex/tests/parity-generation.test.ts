import '@linq.ts/core/mem-join'
import '@linq.ts/core/mem-aggregate'
import { range as coreRange, DirectQueryable, from as fromArray } from '@linq.ts/core'
import { expect } from 'chai'
import { arrayStaff, arrayUsers } from './parity-fixture'
import { clearQueries, executedQueries, provider, type SalaryUser, type User } from './provider'

describe('query-language-parity: selectMany/groupJoin/generation/aggregates', () => {
	beforeEach(() => {
		clearQueries()
	})
	it(' generation roots agree (range/repeat/empty)', async () => {
		const r = await provider.range(1, 10).skip(2).take(3).toArray()
		expect(r).to.deep.equal([3, 4, 5])
		expect(await provider.repeat('x', 2).toArray()).to.deep.equal(['x', 'x'])
		expect(await provider.empty<number>().toArray()).to.deep.equal([])
		expect(await coreRange(1, 10).skip(2).take(3).toArray()).to.deep.equal([3, 4, 5])
	})
	it('generation roots are single DB-side statements (recursive CTE / 1=0)', async () => {
		clearQueries()
		expect(await provider.range(1, 10).skip(2).take(3).toArray()).to.deep.equal([3, 4, 5])
		expect(executedQueries).to.have.length(1)
		const rangeSql = executedQueries[0].sql.toLowerCase()
		expect(rangeSql).to.contain('with recursive')
		expect(rangeSql).to.contain('union all')
		expect(rangeSql).to.contain('limit')
		clearQueries()
		expect(await provider.repeat('x', 2).toArray()).to.deep.equal(['x', 'x'])
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql.toLowerCase()).to.contain('with recursive')
		clearQueries()
		expect(await provider.empty<number>().toArray()).to.deep.equal([])
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql).to.contain('1 = 0')
	})
	it('selectMany over in-memory nesting throws on the SQL surface', async () => {
		const q = provider.from<User>('users') as unknown as Record<string, unknown>
		expect(q.selectMany, 'selectMany').to.be.a('function')
		expect(() =>
			(q.selectMany as (s: (u: User) => User[]) => unknown).call(q, (u) => [u])
		).to.throw(/selectMany\(\) is not supported on Knex/)
		const nested = [{ tags: ['a', 'b'] }, { tags: ['c'] }]
		expect(
			new DirectQueryable(nested, []).selectMany((x: { tags: string[] }) => x.tags).toArray()
		).to.deep.equal(['a', 'b', 'c'])
	})
	it('groupJoin unmatched outers appear with n===0 on Array; Knex rejects explicitly', async () => {
		const orders = [
			{ uid: 1, total: 10 },
			{ uid: 1, total: 20 },
		]
		const local = await fromArray(arrayUsers)
			.groupJoin(
				orders,
				(u) => u.id,
				(o) => o.uid,
				(u, g) => ({ name: u.name, n: g.count() })
			)
			.toArray()
		expect(local.find((r) => r.name === 'Bob')).to.deep.equal({ name: 'Bob', n: 0 })
		// Knex lowers the supported shape to one LEFT JOIN + GROUP BY statement.
		const remote = await provider
			.from<User>('users')
			.groupJoin(
				provider.from<User>('users'),
				(u) => u.id,
				(x) => x.id,
				(u, g) => ({ n: u.name, c: g.count() })
			)
			.toArray()
		const byName = new Map(remote.map((r: { n: string; c: number }) => [r.n, r.c]))
		expect(byName.get('Alice')).to.equal(1)
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql.toLowerCase()).to.contain('left join')
		expect(executedQueries[0].sql.toLowerCase()).to.contain('group by')
	})
	it('fold/minBy/maxBy/parameterness longCount agree', async () => {
		const total = await provider.from<SalaryUser>('staff').aggregate(0, (a, u) => a + u.age)
		const localTotal = await fromArray(arrayStaff).aggregate(0, (a, u) => a + u.age)
		expect(total).to.equal(localTotal)
		expect(await provider.from<User>('users').longCount()).to.equal(
			await fromArray(arrayUsers).longCount()
		)
		expect(await provider.from<SalaryUser>('staff').sum((u) => u.salary)).to.equal(
			await fromArray(arrayStaff).sum((u) => u.salary)
		)
		expect(await fromArray([3, 1, 2]).sum()).to.equal(6)
		const youngest = await provider.from<User>('users').minBy((u) => u.age)
		expect(youngest?.name).to.equal('Alice')
		const oldest = await provider.from<User>('users').maxBy((u) => u.age)
		expect(oldest?.name).to.equal('Charlie')
		expect(
			executedQueries.filter((q) => q.sql.toLowerCase().includes('order by')).length
		).to.be.greaterThan(0)
	})
})
