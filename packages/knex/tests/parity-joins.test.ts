import '@linq.ts/core/mem-join'
import { from as fromArray } from '@linq.ts/core'
import { expect } from 'chai'
import { arrayDepartments, arrayStaff, arrayUsers, sortRows } from './parity-fixture'
import {
	clearQueries,
	type Department,
	executedQueries,
	provider,
	type SalaryUser,
	type User,
} from './provider'

describe('query-language-parity: joins', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('inner join matches Array pairs through the result selector', async () => {
		const remote = await provider
			.from<User>('users')
			.join(
				'departments',
				(u) => u.department,
				(d: Department) => d.name,
				(u, d) => ({ user: u.name, deptId: d!.id })
			)
			.toArray()
		const local = await fromArray(arrayUsers)
			.join(
				arrayDepartments,
				(u) => u.department,
				(d) => d.name,
				(u, d) => ({ user: u.name, deptId: d!.id })
			)
			.toArray()
		expect(sortRows(remote)).to.deep.equal(sortRows(local))
		expect(remote).to.have.length(4)
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql).to.contain('join')
	})

	it('self left-join preserves manager-less rows with null inner', async () => {
		const remote = await provider
			.from<SalaryUser>('staff')
			.join(
				'staff',
				(u) => u.managerId,
				(m: SalaryUser) => m.id,
				(u, m) => ({ user: u.name, manager: m?.name ?? null }),
				'left'
			)
			.toArray()
		const local = await fromArray(arrayStaff)
			.join(
				arrayStaff,
				(u) => u.managerId,
				(m) => m.id,
				(u, m) => ({ user: u.name, manager: m?.name ?? null }),
				'left'
			)
			.toArray()
		expect(sortRows(remote)).to.deep.equal(sortRows(local))
		expect(remote.find((r) => r.user === 'Alice')).to.deep.equal({ user: 'Alice', manager: null })
	})

	it('rejects in-memory inners with an explicit message', async () => {
		let error: unknown
		try {
			await provider
				.from<User>('users')
				.join(
					[{ name: 'HR' }] as Department[],
					(u) => u.department,
					(d) => d.name,
					(u) => ({ user: u.name })
				)
				.toArray()
		} catch (e) {
			error = e
		}
		expect((error as Error)?.message).to.match(/in-memory rows/)
	})
})
