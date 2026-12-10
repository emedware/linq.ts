import { expect } from 'chai'
import type { KnexQueryable } from '../src/index'
import { clearQueries, executedQueries, provider, type User } from './provider'

/** Statement budgets per operator: how many statements a composed query may emit. */
const budgets: Record<string, number> = {
	'where/order/skip/take/distinct/join/groupBy/aggregates': 1,
	'sequenceEqual/count-probe': 2,
	'single/any/contains': 1,
}

describe('query-language-parity: deferred diagnostics', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('documents per-operator statement budgets', () => {
		expect(budgets['where/order/skip/take/distinct/join/groupBy/aggregates']).to.equal(1)
		expect(budgets['sequenceEqual/count-probe']).to.equal(2)
		expect(budgets['single/any/contains']).to.equal(1)
	})

	it('toSQL() shows LIMIT 2 OFFSET 1 with bound parameters and executes nothing', () => {
		const q = provider
			.from<User>('users')
			.orderBy((u) => u.age)
			.skip(1)
			.take(2) as unknown as KnexQueryable<User>
		const plan = q.toSQL()
		expect(plan.sql.toLowerCase()).to.contain('limit')
		expect(plan.sql.toLowerCase()).to.contain('offset')
		expect(plan.bindings).to.deep.equal([2, 1])
		// Deferred: compiling the plan must not execute anything.
		expect(executedQueries).to.have.length(0)
	})

	it('toQueryPlan() returns the single-statement list without executing', () => {
		const q = provider
			.from<User>('users')
			.where((u) => u.age > 30) as unknown as KnexQueryable<User>
		const plan = q.toQueryPlan()
		expect(plan).to.have.length(1)
		expect(plan[0].sql.toLowerCase()).to.contain('where')
		expect(plan[0].bindings).to.deep.equal([30])
		expect(executedQueries).to.have.length(0)
	})
})

describe('HAVING statement budget', () => {
	it('emits GROUP BY and HAVING in one deferred statement', async () => {
		clearQueries()
		const q = provider.from<User>('users').groupBy(
			(u) => u.department,
			(key, entries) => ({ dept: key, n: entries.count() }),
			(key, entries) => key === 'HR' && entries.count() > 1
		) as KnexQueryable<{ dept: string; n: number }>
		expect(q.toSQL()).to.deep.include({
			sql: 'select `department` as `dept`, COUNT(*) as `n` from `users` group by `department` having (`department` = ? AND COUNT(*) > ?)',
		})
		expect(q.toSQL().bindings).to.deep.equal(['HR', 1])
		expect(executedQueries).to.have.length(0)
		expect(await q.toArray()).to.deep.equal([{ dept: 'HR', n: 2 }])
		expect(executedQueries).to.have.length(1)
	})
})
