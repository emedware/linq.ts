import { expect } from 'chai'
import { from, InvalidOperationException } from '../src'
import '../src/mem-order'
import '../src/mem-group'
import '../src/mem-aggregate'
import '../src/mem-sequence'

interface User {
	id: number
	name: string
	age: number
	department: string
}

const users: User[] = [
	{ id: 1, name: 'Alice', age: 25, department: 'HR' },
	{ id: 2, name: 'Bob', age: 30, department: 'HR' },
	{ id: 3, name: 'Charlie', age: 35, department: 'Eng' },
]

const fallback: User = { id: 0, name: 'Fallback', age: 0, department: 'None' }

describe('linq-parity-gaps: core provider', () => {
	it('defaultIfEmpty passes through non-empty and chains selectors', async () => {
		expect(await from([1, 2]).defaultIfEmpty(99).toArray()).to.deep.equal([1, 2])
		expect(
			await from(users)
				.where((u) => u.age > 100)
				.defaultIfEmpty(fallback)
				.select((u) => u.name)
				.toArray()
		).to.deep.equal([fallback.name])
		expect(
			await from(users)
				.where((u) => u.age > 100)
				.defaultIfEmpty()
				.toArray()
		).to.deep.equal([])
		expect(
			await from(users)
				.where((u) => u.age > 100)
				.defaultIfEmpty(fallback)
				.toArray()
		).to.deep.equal([fallback])
	})

	it('average aliases avg and empty min/max/average throw', async () => {
		expect(await from(users).average((u) => u.age)).to.equal(await from(users).avg((u) => u.age))
		expect(await from(users).sum((u) => u.age)).to.equal(90)
		for (const op of ['min', 'max', 'average'] as const) {
			let err: unknown = null
			try {
				await (from(users).where((u) => u.age > 100) as any)[op]((u: User) => u.age)
			} catch (e) {
				err = e
			}
			expect(err).to.be.instanceOf(InvalidOperationException)
			expect((err as Error).message).to.contain(op === 'average' ? 'avg' : op)
		}
		expect(
			await from(users)
				.where((u) => u.age > 100)
				.sum((u) => u.age)
		).to.equal(0)
		expect(
			await from(users)
				.where((u) => u.age > 100)
				.count()
		).to.equal(0)
	})

	it('countBy groups and counts', async () => {
		const rows = await from(users)
			.countBy((u) => u.department)
			.toArray()
		const byKey = new Map(rows.map((r) => [r.key, r.count]))
		expect(byKey.get('HR')).to.equal(2)
		expect(byKey.get('Eng')).to.equal(1)
	})

	it('toDictionary/toLookup/toHashSet/toList/cast/ofType', async () => {
		const dict = await from(users).toDictionary((u) => u.id)
		expect(dict.get(1)).to.deep.equal(users[0])
		const names = await from(users).toDictionary(
			(u) => u.id,
			(u) => u.name
		)
		expect(names.get(2)).to.equal('Bob')
		const lookup = await from(users).toLookup((u) => u.department)
		expect(lookup.get('HR')).to.have.length(2)
		expect(lookup.get('Eng')).to.have.length(1)
		expect(await from([1, 2, 2, 3]).toHashSet()).to.deep.equal(new Set([1, 2, 3]))
		expect(await from([1, 2]).toList()).to.deep.equal([1, 2])
		expect(
			await from([1, 2])
				.cast((x) => String(x))
				.toArray()
		).to.deep.equal(['1', '2'])
		const mixed: (number | string)[] = [1, 'a', 2, 'b']
		expect(
			await from(mixed)
				.ofType((x): x is string => typeof x === 'string')
				.toArray()
		).to.deep.equal(['a', 'b'])
	})

	it('order/orderDescending sort scalars naturally', async () => {
		expect(await from([3, 1, 2]).order().toArray()).to.deep.equal([1, 2, 3])
		expect(await from([1, 2, 3]).orderDescending().toArray()).to.deep.equal([3, 2, 1])
		expect(await from(['b', 'a']).order().toArray()).to.deep.equal(['a', 'b'])
	})
})
