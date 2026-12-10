import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-aggregate'
import { from as fromArray } from '@linq.ts/core'
import { expect } from 'chai'
import { arrayStaff, sortRows } from './parity-fixture'
import { clearQueries, executedQueries, provider, type SalaryUser } from './provider'

describe('query-language-parity: groupBy subqueries', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('grouped aggregates with a where-filtered count match Array', async () => {
		const remote = sortRows(
			await provider
				.from<SalaryUser>('staff')
				.groupBy(
					(u) => u.department,
					(key, entries) => ({
						department: key,
						headcount: entries.count(),
						seniors: entries.count((i) => i.age >= 30),
						payroll: entries.sum((i) => i.salary),
					})
				)
				.toArray()
		)
		const local = sortRows(
			await fromArray(arrayStaff)
				.groupBy(
					(u) => u.department,
					(key, entries) => ({
						department: key,
						headcount: entries.count(),
						seniors: entries.count((i: SalaryUser) => i.age >= 30),
						payroll: entries.sum((i: SalaryUser) => i.salary),
					})
				)
				.toArray()
		)
		expect(remote).to.deep.equal(local)
		expect(remote).to.deep.equal([
			{ department: 'HR', headcount: 2, seniors: 1, payroll: 105000 },
			{ department: 'IT', headcount: 2, seniors: 1, payroll: 125000 },
		])
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql).to.contain('COUNT(CASE WHEN')
	})

	it('groupBy where-filtered sum matches Array', async () => {
		const remote = await provider
			.from<SalaryUser>('staff')
			.groupBy(
				(u) => u.department,
				(key, entries) => ({
					department: key,
					seniorPay: entries.where((i) => i.age >= 30).sum((i) => i.salary),
				})
			)
			.toArray()
		const local = await fromArray(arrayStaff)
			.groupBy(
				(u) => u.department,
				(key, entries) => ({
					department: key,
					seniorPay: entries.where((i: SalaryUser) => i.age >= 30).sum((i: SalaryUser) => i.salary),
				})
			)
			.toArray()
		expect(sortRows(remote)).to.deep.equal(sortRows(local))
	})

	it('expression decade keys match Array buckets', async () => {
		const remote = await provider
			.from<SalaryUser>('staff')
			.groupBy(
				(u) => Math.floor(u.age / 10) * 10,
				(key, entries) => ({
					decade: key,
					headcount: entries.count(),
					payroll: entries.sum((i) => i.salary),
				})
			)
			.toArray()
		const local = await fromArray(arrayStaff)
			.groupBy(
				(u) => Math.floor(u.age / 10) * 10,
				(key, entries) => ({
					decade: key,
					headcount: entries.count(),
					payroll: entries.sum((i: SalaryUser) => i.salary),
				})
			)
			.toArray()
		expect(sortRows(remote)).to.deep.equal(sortRows(local))
		expect(remote).to.deep.equal([
			{ decade: 20, headcount: 2, payroll: 115000 },
			{ decade: 30, headcount: 2, payroll: 115000 },
		])
	})
})
