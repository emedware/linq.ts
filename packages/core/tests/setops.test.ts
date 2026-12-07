import { expect } from 'chai'
import {
	DirectQuerySource,
	type DirectQuerySource as DirectQuerySourceType,
	empty,
	from,
	MemStore,
	range,
	repeat,
} from '../src'

/** Sync in-memory root: the only surface carrying the memory-only sequence ops. */
function sync<Entry>(rows: Entry[]): DirectQuerySourceType<Entry> {
	return new DirectQuerySource(rows, [])
}

function* genOf<T>(rows: T[]): Generator<T> {
	yield* rows
}

function isOneShot<T>(rows: Iterable<T>): boolean {
	const a = [...rows].length
	const b = [...rows].length
	return a > 0 && b === 0
}

const users = [
	{ id: 1, name: 'Alice', age: 25 },
	{ id: 2, name: 'Bob', age: 30 },
	{ id: 3, name: 'Charlie', age: 25 },
]

describe('set operations + windows', () => {
	it('concat/union/intersect/except (+By)', async () => {
		expect(await from([1, 2]).concat([2, 3]).toArray()).to.deep.equal([1, 2, 2, 3])
		expect(await from([1, 2, 2]).union([2, 3]).toArray()).to.deep.equal([1, 2, 3])
		expect(await from([1, 2, 3]).intersect([2, 3, 4]).toArray()).to.deep.equal([2, 3])
		expect(await from([1, 2, 3]).except([2]).toArray()).to.deep.equal([1, 3])
		expect(
			await from(users)
				.unionBy([{ id: 9, name: 'X', age: 99 }], (u) => u.age)
				.toArray()
		).to.have.length(3)
		expect(
			await from(users)
				.intersectBy([{ id: 9, name: 'X', age: 25 }], (u) => u.age)
				.toArray()
		).to.deep.equal([{ id: 1, name: 'Alice', age: 25 }])
		expect(
			await from(users)
				.exceptBy([{ id: 9, name: 'X', age: 25 }], (u) => u.age)
				.toArray()
		).to.deep.equal([{ id: 2, name: 'Bob', age: 30 }])
		expect(
			await from(users)
				.distinctBy((u) => u.age)
				.toArray()
		).to.have.length(2)
	})
	it('reverse/append/prepend/skipLast/takeLast/chunk/zip + indexed (sync-only)', async () => {
		expect(sync([1, 2, 3]).reverse().toArray()).to.deep.equal([3, 2, 1])
		expect(sync([1, 2]).append(3).toArray()).to.deep.equal([1, 2, 3])
		expect(sync([2, 3]).prepend(1).toArray()).to.deep.equal([1, 2, 3])
		expect(sync([1, 2, 3, 4]).skipLast(2).toArray()).to.deep.equal([1, 2])
		expect(sync([1, 2, 3, 4]).takeLast(2).toArray()).to.deep.equal([3, 4])
		expect(sync([1, 2, 3, 4, 5]).chunk(2).toArray()).to.deep.equal([[1, 2], [3, 4], [5]])
		expect(
			sync([1, 2, 3])
				.zip(['a', 'b'], (n, s) => `${n}${s}`)
				.toArray()
		).to.deep.equal(['1a', '2b'])
		expect(
			sync([10, 20, 30])
				.whereIndexed((_x, i) => i > 0)
				.toArray()
		).to.deep.equal([20, 30])
		expect(
			sync([10, 20])
				.selectIndexed((x, i) => ({ v: x, i }))
				.toArray()
		).to.deep.equal([
			{ v: 10, i: 0 },
			{ v: 20, i: 1 },
		])
		expect(
			sync([1, 2, 1, 3, 2])
				.skipWhile((x) => x < 2)
				.toArray()
		).to.deep.equal([2, 1, 3, 2])
		expect(
			sync([2, 3, 1])
				.takeWhile((x) => x > 1)
				.toArray()
		).to.deep.equal([2, 3])
	})
	it('range/repeat/empty + aggregates', async () => {
		expect(await range(3, 3).toArray()).to.deep.equal([3, 4, 5])
		expect(await repeat('x', 2).toArray()).to.deep.equal(['x', 'x'])
		expect(await empty<number>().toArray()).to.deep.equal([])
		expect(await range(1, 10).skip(2).take(3).toArray()).to.deep.equal([3, 4, 5])
		expect(await from(users).aggregate(0, (a, u) => a + u.age)).to.equal(80)
		expect(
			await from(users).aggregate(
				0,
				(a, u) => a + u.age,
				(a) => a * 2
			)
		).to.equal(160)
		expect(
			await from(users)
				.aggregateBy(
					(u) => (u.age > 26 ? 's' : 'j'),
					0,
					(a, u) => a + u.age
				)
				.toArray()
		).to.deep.equal([
			{ key: 'j', value: 50 },
			{ key: 's', value: 30 },
		])
		expect(await from(users).longCount()).to.equal(3)
		expect(await from([3, 1, 2]).sum()).to.equal(6)
		expect(await from([3, 1, 2]).avg()).to.equal(2)
		expect(await from([3, 1, 2]).min()).to.equal(1)
		expect(await from([3, 1, 2]).max()).to.equal(3)
		expect(await from(users).minBy((u) => u.age)).to.deep.equal(users[0])
		expect(await from(users).maxBy((u) => u.age)).to.deep.equal(users[1])
		expect(await from([] as typeof users).minBy((u) => u.age)).to.be.null
	})
	it('selectMany/groupJoin', async () => {
		const nested = [{ tags: ['a', 'b'] }, { tags: ['c'] }]
		expect(
			sync(nested)
				.selectMany((x) => x.tags)
				.toArray()
		).to.deep.equal(['a', 'b', 'c'])
		const orders = [
			{ uid: 1, total: 10 },
			{ uid: 1, total: 20 },
			{ uid: 2, total: 5 },
		]
		const res = await from(users)
			.groupJoin(
				orders,
				(u) => u.id,
				(o) => o.uid,
				(u, g) => ({ name: u.name, n: g.count() })
			)
			.toArray()
		expect(res.find((r) => r.name === 'Alice')).to.deep.equal({ name: 'Alice', n: 2 })
		expect(res.find((r) => r.name === 'Charlie')).to.deep.equal({ name: 'Charlie', n: 0 })
	})
	it('iterable roots: Set + generator roots match arrays', async () => {
		const over25 = (u: { age: number }) => u.age > 25
		const names = (u: { name: string }) => u.name
		const arr = await from(users).where(over25).select(names).toArray()
		expect(await from(new Set(users)).where(over25).select(names).toArray()).to.deep.equal(arr)
		expect(await from(genOf(users)).where(over25).select(names).toArray()).to.deep.equal(arr)
		expect(
			await from(users)
				.union(new Set([{ id: 9, name: 'X', age: 99 }]))
				.toArray()
		).to.have.length(4)
		expect(
			await from(users)
				.union(genOf([{ id: 9, name: 'X', age: 99 }]))
				.toArray()
		).to.have.length(4)
		expect(
			await from([1, 2, 3])
				.intersect(new Set([2, 3, 4]))
				.toArray()
		).to.deep.equal([2, 3])
		expect(
			await from([1, 2, 3])
				.intersect(genOf([2, 3, 4]))
				.toArray()
		).to.deep.equal([2, 3])
		expect(
			await from([1, 2, 3])
				.except(new Set([2]))
				.toArray()
		).to.deep.equal([1, 3])
		expect(
			await from([1, 2, 3])
				.except(genOf([2]))
				.toArray()
		).to.deep.equal([1, 3])
		expect(
			await from(users)
				.exceptBy(new Set([{ id: 9, name: 'X', age: 25 }]), (u) => u.age)
				.toArray()
		).to.deep.equal([{ id: 2, name: 'Bob', age: 30 }])
		expect(
			await from([1, 2])
				.concat(new Set([2, 3]))
				.toArray()
		).to.deep.equal([1, 2, 2, 3])
		expect(
			await from([1, 2])
				.concat(genOf([2, 3]))
				.toArray()
		).to.deep.equal([1, 2, 2, 3])
		expect(
			sync([1, 2, 3])
				.zip(new Set(['a', 'b']), (n, s) => `${n}${s}`)
				.toArray()
		).to.deep.equal(['1a', '2b'])
	})
	it('iterable roots: string roots rejected, composition + iteration', async () => {
		expect(() => from('abc' as never)).to.throw(/non-string Iterable/)
		// [Symbol.iterator] on the sync pipeline (DirectQuerySource), per task 1.2:
		const filtered = from(users).where((u) => u.age > 25)
		const sync = (filtered as unknown as { syncSource: DirectQuerySource<(typeof users)[number]> })
			.syncSource
		const seen: string[] = []
		for (const u of sync) seen.push(u.name)
		expect(seen).to.deep.equal(['Bob'])
		// A chained query composes as a `from()` root:
		expect(await from(sync).toArray()).to.have.length(1)
	})
	it('generation roots are lazy + re-iterable, one-shot generators documented', async () => {
		const r = range(1, 3)
		expect(await r.toArray()).to.deep.equal([1, 2, 3])
		expect(await r.toArray()).to.deep.equal([1, 2, 3])
		expect(await range(1, 10).skip(2).take(3).toArray()).to.deep.equal([3, 4, 5])
		const rp = repeat('x', 2)
		expect(await rp.toArray()).to.deep.equal(['x', 'x'])
		expect(await rp.toArray()).to.deep.equal(['x', 'x'])
		expect(await empty<number>().toArray()).to.deep.equal([])
		expect(MemStore.instance).to.equal(MemStore.instance)
		const oneShot = from(genOf([1, 2, 3]))
		expect(await oneShot.toArray()).to.deep.equal([1, 2, 3])
		expect(await oneShot.toArray()).to.deep.equal([])
		expect(isOneShot(genOf([1]))).to.equal(true)
		expect(isOneShot([1])).to.equal(false)
		expect(await from(new Set(users)).count()).to.equal(users.length)
	})
})
