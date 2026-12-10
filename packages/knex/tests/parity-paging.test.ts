import { from as fromArray } from '@linq.ts/core'
import { expect } from 'chai'
import { arrayUsers, sortRows } from './parity-fixture'
import { clearQueries, executedQueries, provider, type User } from './provider'
import '@linq.ts/core/mem-set'
import '@linq.ts/core/mem-aggregate'
import '@linq.ts/core/mem-order'

describe('query-language-parity: paging and ordering', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('orderBy().skip().take() matches Array with LIMIT/OFFSET in one statement', async () => {
		const remote = await provider
			.from<User>('users')
			.orderBy((u) => u.age)
			.skip(1)
			.take(2)
			.toArray()
		const local = await fromArray(arrayUsers)
			.orderBy((u) => u.age)
			.skip(1)
			.take(2)
			.toArray()
		expect(remote).to.deep.equal(local)
		expect(remote.map((r) => r.name)).to.deep.equal(['David', 'Bob'])
		expect(executedQueries).to.have.length(1)
		const sql = executedQueries[0].sql.toLowerCase()
		expect(sql).to.contain('limit')
		expect(sql).to.contain('offset')
	})

	it('distinct() matches Array dedup in one SELECT DISTINCT', async () => {
		const remote = await provider
			.from<User>('users')
			.select((u) => ({ department: u.department }))
			.distinct()
			.toArray()
		const local = await fromArray(arrayUsers)
			.select((u) => ({ department: u.department }))
			.distinct()
			.toArray()
		expect(sortRows(remote)).to.deep.equal(sortRows(local))
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql).to.contain('distinct')
	})

	it('orderBy().thenBy() orders stably on both providers', async () => {
		const remote = await provider
			.from<User>('users')
			.orderBy((u) => u.department)
			.thenBy((u) => u.age)
			.toArray()
		const local = await fromArray(arrayUsers)
			.orderBy((u) => u.department)
			.thenBy((u: User) => u.age)
			.toArray()
		expect(remote.map((r) => r.name)).to.deep.equal(local.map((r) => r.name))
		expect(remote.map((r) => r.name)).to.deep.equal(['Alice', 'Charlie', 'David', 'Bob'])
		expect(executedQueries).to.have.length(1)
	})

	it('thenByDescending flips only the second key', async () => {
		const remote = await provider
			.from<User>('users')
			.orderBy((u) => u.department)
			.thenByDescending((u) => u.age)
			.toArray()
		const local = await fromArray(arrayUsers)
			.orderBy((u) => u.department)
			.thenByDescending((u) => u.age)
			.toArray()
		expect(remote.map((r) => r.name)).to.deep.equal(local.map((r) => r.name))
	})

	it('count(predicate) and aggregates over the paginated window match', async () => {
		const remoteCount = await provider.from<User>('users').count((u) => u.age > 28)
		const localCount = await fromArray(arrayUsers).count((u) => u.age > 28)
		expect(remoteCount).to.equal(localCount).and.to.equal(2)

		const remoteSum = await provider
			.from<User>('users')
			.orderBy((u) => u.age)
			.skip(1)
			.take(2)
			.sum((u) => u.age)
		const localSum = await fromArray(arrayUsers)
			.orderBy((u) => u.age)
			.skip(1)
			.take(2)
			.sum((u) => u.age)
		expect(remoteSum).to.equal(localSum).and.to.equal(58)
	})
})
