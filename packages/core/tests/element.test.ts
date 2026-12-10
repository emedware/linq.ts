import { expect } from 'chai'
import { from } from '../src'
import '@linq.ts/core/mem-order'

interface User {
	id: number
	name: string
	age: number
}
const users: User[] = [
	{ id: 1, name: 'Alice', age: 25 },
	{ id: 2, name: 'Bob', age: 30 },
	{ id: 3, name: 'Charlie', age: 20 },
	{ id: 4, name: 'David', age: 35 },
]

describe('element accessors', () => {
	it('first() returns head; first(pred) short-circuits', async () => {
		let calls = 0
		const r = await from(users)
			.where((u) => {
				calls++
				return u.age > 0
			})
			.first()
		expect(r).to.deep.equal(users[0])
		expect(calls).to.equal(1)
		expect(
			await from(users)
				.orderBy((u) => u.age)
				.first((u) => u.age > 28)
		).to.deep.equal({ id: 2, name: 'Bob', age: 30 })
	})
	it('first() throws on empty; firstOrDefault returns dft ?? null', async () => {
		let err: unknown = null
		try {
			await from(users)
				.where((u) => u.age > 100)
				.first()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/no elements/)
		expect(
			await from(users)
				.where((u) => u.age > 100)
				.firstOrDefault()
		).to.be.null
		expect(
			await from(users)
				.where((u) => u.age > 100)
				.firstOrDefault(null, users[0])
		).to.deep.equal(users[0])
	})
	it('single() enforces cardinality (0/1/>1)', async () => {
		expect(
			await from(users)
				.where((u) => u.id === 1)
				.single()
		).to.deep.equal(users[0])
		let empty: unknown = null
		try {
			await from(users)
				.where((u) => u.age > 100)
				.single()
		} catch (e) {
			empty = e
		}
		expect((empty as Error).message).to.match(/no elements/)
		let dup: unknown = null
		try {
			await from(users)
				.where((u) => u.age > 20)
				.single()
		} catch (e) {
			dup = e
		}
		expect((dup as Error).message).to.match(/more than one/)
		expect(
			await from(users)
				.where((u) => u.age > 100)
				.singleOrDefault()
		).to.be.null
		// singleOrDefault rethrows cardinality violations (C# parity)
		let dup2: unknown = null
		try {
			await from(users)
				.where((u) => u.age > 20)
				.singleOrDefault()
		} catch (e) {
			dup2 = e
		}
		expect((dup2 as Error).message).to.match(/more than one/)
	})
	it('last()/elementAt families', async () => {
		expect(
			await from(users)
				.orderBy((u) => u.age)
				.last()
		).to.deep.equal({ id: 4, name: 'David', age: 35 })
		expect(
			await from(users)
				.orderBy((u) => u.age)
				.last((u) => u.age < 30)
		).to.deep.equal({ id: 1, name: 'Alice', age: 25 })
		expect(
			await from(users)
				.where((u) => u.age > 100)
				.lastOrDefault()
		).to.be.null
		expect(
			await from(users)
				.orderBy((u) => u.age)
				.elementAt(1)
		).to.deep.equal({ id: 1, name: 'Alice', age: 25 })
		let oob: unknown = null
		try {
			await from(users).elementAt(99)
		} catch (e) {
			oob = e
		}
		expect((oob as Error).message).to.match(/out of range/)
		expect(await from(users).elementAtOrDefault(99, users[0])).to.deep.equal(users[0])
	})
})
