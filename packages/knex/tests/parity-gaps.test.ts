import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-aggregate'
import '@linq.ts/core/mem-order'
import '@linq.ts/core/mem-sequence'
import { from as fromArray } from '@linq.ts/core'
import { expect } from 'chai'
import { arrayStaff, arrayUsers, sortRows } from './parity-fixture'
import { clearQueries, executedQueries, provider, type SalaryUser, type User } from './provider'

interface FallbackUser extends User {}

const fallback: FallbackUser = { id: 0, name: 'Fallback', age: 0, department: 'None' }

describe('linq-parity-gaps: knex provider', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('defaultIfEmpty passes through non-empty, yields fallback, then chains', async () => {
		const pass = await provider.from<User>('users').defaultIfEmpty(fallback).toArray()
		expect(pass).to.have.length(4)
		const empty = await provider
			.from<User>('users')
			.where((u) => u.age > 100)
			.defaultIfEmpty(fallback)
			.toArray()
		expect(empty).to.deep.equal([fallback])
		const chained = await provider
			.from<User>('users')
			.where((u) => u.age > 100)
			.defaultIfEmpty(fallback)
			.select((u) => ({ name: u.name }))
			.toArray()
		expect(chained).to.deep.equal([{ name: fallback.name }])
		const noDefault = await provider
			.from<User>('users')
			.where((u) => u.age > 100)
			.defaultIfEmpty()
			.toArray()
		expect(noDefault).to.deep.equal([])
	})

	it('average aliases avg and empty min/max/average throw', async () => {
		const avg = await provider.from<SalaryUser>('staff').avg((u) => u.age)
		const average = await provider.from<SalaryUser>('staff').average((u) => u.age)
		expect(average).to.equal(avg)
		const localAvg = await fromArray(arrayStaff).average((u) => u.age)
		expect(average).to.equal(localAvg)
		for (const op of ['min', 'max', 'average'] as const) {
			let err: unknown = null
			try {
				const q = provider.from<User>('users').where((u) => u.age > 100) as any
				await q[op]((u: User) => u.age)
			} catch (e) {
				err = e
			}
			expect((err as Error)?.name).to.equal('InvalidOperationException')
			expect((err as Error)?.message).to.contain(op === 'average' ? 'avg' : op)
		}
		expect(
			await provider
				.from<User>('users')
				.where((u) => u.age > 100)
				.sum((u) => u.age)
		).to.equal(0)
		expect(
			await provider
				.from<User>('users')
				.where((u) => u.age > 100)
				.count()
		).to.equal(0)
	})

	it('countBy matches Array headcount', async () => {
		const remote = await (
			provider.from<User>('users').countBy((u) => u.department) as unknown as {
				toArray(): Promise<{ key: string; count: number }[]>
			}
		).toArray()
		const local = await fromArray(arrayUsers)
			.countBy((u) => u.department)
			.toArray()
		expect(sortRows(remote)).to.deep.equal(sortRows(local))
		expect(executedQueries[executedQueries.length - 1].sql.toLowerCase()).to.contain('group by')
	})

	it('toDictionary/toLookup/toHashSet/toList/cast/ofType via materialization', async () => {
		const dict = await provider.from<User>('users').toDictionary((u) => u.id)
		expect(dict.get(1)?.name).to.equal('Alice')
		const names = await provider.from<User>('users').toDictionary(
			(u) => u.id,
			(u) => u.name
		)
		expect(names.get(2)).to.equal('Bob')
		const lookup = await provider.from<User>('users').toLookup((u) => u.department)
		expect(lookup.get('HR')).to.have.length(2)
		const set = await provider
			.from<User>('users')
			.select((u) => u.department)
			.toHashSet()
		expect([...set].sort()).to.deep.equal(['HR', 'IT'])
		const list = await provider
			.from<User>('users')
			.where((u) => u.age > 28)
			.toList()
		expect(list.map((r) => r.name).sort()).to.deep.equal(['Bob', 'Charlie'])
		const casted = await provider
			.from<User>('users')
			.select((u) => u.age)
			.cast((x) => x as unknown as number)
			.toArray()
		expect(casted.slice().sort((a, b) => a - b)).to.deep.equal([25, 28, 30, 35])
		// typeof-guard is not translatable SQL: assert explicit rejection.
		let ofTypeErr: unknown = null
		try {
			provider
				.from<User>('users')
				.select((u) => u.name)
				.ofType((x): x is string => typeof x === 'string')
		} catch (e) {
			ofTypeErr = e
		}
		expect((ofTypeErr as Error).message).to.match(/ofType.*not translatable on Knex/)
		const onlyStrings = await provider
			.from<User>('users')
			.where((u) => u.age > 28)
			.toArray()
		expect(onlyStrings).to.have.length(2)
	})

	it('order/orderDescending sort scalars on both providers', async () => {
		const asc = await provider
			.from<User>('users')
			.select((u) => u.age)
			.order()
			.toArray()
		expect(asc).to.deep.equal([25, 28, 30, 35])
		const desc = await provider
			.from<User>('users')
			.select((u) => u.age)
			.orderDescending()
			.toArray()
		expect(desc).to.deep.equal([35, 30, 28, 25])
		const local = await fromArray([3, 1, 2]).order().toArray()
		expect(local).to.deep.equal([1, 2, 3])
	})

	it('untranslatable ofType guards reject explicitly', async () => {
		let err3: unknown = null
		try {
			const evil = 'x'
			provider.from<User>('users').ofType((u): u is User => (u as User).name === evil)
		} catch (e) {
			err3 = e
		}
		expect((err3 as Error)?.message).to.match(/ofType.*not translatable on Knex/)
	})
})
