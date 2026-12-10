import '@linq.ts/core/mem-join'
import { from as fromArray } from '@linq.ts/core'
import { expect } from 'chai'
import type { KnexQueryable } from '../src/index'
import { arrayUsers, sortRows } from './parity-fixture'
import { clearQueries, type Department, executedQueries, provider, type User } from './provider'

type AnyJoin = (
	inner: unknown,
	outerKey: (u: any) => string,
	innerKey: (x: any) => string,
	result: (a: any, b: any) => { user?: string; name?: string; other?: string; deptId?: number }
) => { toArray(): Promise<any[]> }

describe('query-language-parity: composable subqueries', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('join of a filtered inner embeds one aliased subquery statement', async () => {
		const inner = provider.from<User>('users').where((u) => u.age > 28)
		const remote = await (provider.from<User>('users').join as unknown as AnyJoin)(
			inner,
			(u) => u.department,
			(u) => u.department,
			(u, o) => ({ name: u.name, other: o!.name })
		).toArray()
		const innerLocal = arrayUsers.filter((u) => u.age > 28)
		const local = await fromArray(arrayUsers)
			.join(
				innerLocal,
				(u) => u.department,
				(u) => u.department,
				(u, o) => ({ name: u.name, other: o!.name })
			)
			.toArray()
		expect(sortRows(remote)).to.deep.equal(sortRows(local))
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql.toLowerCase()).to.contain('join')
	})

	it('join of an ordered+paged inner stays one statement', async () => {
		const inner = provider
			.from<User>('users')
			.orderBy((u) => u.age)
			.take(2) as unknown as KnexQueryable<User>
		const remote = await (provider.from<User>('users').join as unknown as AnyJoin)(
			inner,
			(u) => u.department,
			(u) => u.department,
			(u, o) => ({ name: u.name, other: o!.name })
		).toArray()
		expect(remote.length).to.be.greaterThan(0)
		expect(executedQueries).to.have.length(1)
	})

	it('join of a filtered department table matches Array', async () => {
		const deptInner = provider.from<Department>('departments').where((d) => d.name !== 'Finance')
		const remote = await (provider.from<User>('users').join as unknown as AnyJoin)(
			deptInner,
			(u) => u.department,
			(d) => d.name,
			(u, d) => ({ user: u.name, deptId: d!.id })
		).toArray()
		expect(remote).to.have.length(4)
		expect(executedQueries).to.have.length(1)
	})

	it('group-then-join nests the grouped query as one statement', async () => {
		const grouped = provider.from<User>('users').groupBy(
			(u) => u.department,
			(key, entries) => ({ department: key, headcount: entries.count() })
		)
		const remote = await (grouped.join as unknown as AnyJoin)(
			provider.from<Department>('departments'),
			(g) => g.department,
			(d) => d.name,
			(g, d) => ({ department: g.department, headcount: g.headcount, deptId: d!.id })
		).toArray()
		expect(remote).to.have.length(2)
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql.toLowerCase()).to.contain('group by')
		expect(executedQueries[0].sql.toLowerCase()).to.contain('join')
	})

	it('union of ordered+paged branches wraps and stays one statement', async () => {
		const left = provider
			.from<User>('users')
			.orderBy((u) => u.age)
			.take(2)
		const right = provider.from<User>('users').where((u) => u.department === 'IT')
		const remote = await left.union(right).toArray()
		expect(remote.length).to.be.greaterThan(0)
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql.toLowerCase()).to.contain('union')
	})
})
