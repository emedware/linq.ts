import { expect } from 'chai'
import {
	DirectQueryable,
	type DirectQueryable as DirectQueryableType,
	empty,
	from,
	MemStore,
	type Queryable,
	range,
	repeat,
	type SyncQueryable,
} from '../src'
import '../src/mem-set'
import '../src/mem-group'
import '../src/mem-join'
import '../src/mem-aggregate'
import '../src/mem-sequence'

/** Sync in-memory root (shared sequence surface, plain terminals). */
function sync<Entry>(rows: Entry[]): DirectQueryableType<Entry> {
	return new DirectQueryable(rows, [])
}

// Compile-time flavor/inference cases (task 1.1): generic helpers over the
// shared shape must keep sync plain / async promised results, and
// chunk/zip/selectMany must infer their output element types.
type Assert<T extends true> = T
type Eq<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
function genericSequence<Q extends Queryable<number> | SyncQueryable<number>>(q: Q) {
	return q
}
type Entry = { age: number; tags: string[] }
declare const aq: Queryable<Entry>
declare const sq: SyncQueryable<Entry>
type _AsyncChunkIsPromise = Assert<
	Eq<
		ReturnType<typeof aq.chunk> extends Queryable<{ age: number; tags: string[] }[]> ? true : false,
		true
	>
>
type _SyncChunkIsPlain = Assert<
	Eq<
		ReturnType<typeof sq.chunk> extends SyncQueryable<{ age: number; tags: string[] }[]>
			? true
			: false,
		true
	>
>
// zip/selectMany output inference is asserted at the call sites in the
// runtime cases below (`const rows: Promise<string[]> = …zip(…).toArray()`).
void genericSequence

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
	it('reverse/append/prepend/skipLast/takeLast/chunk/zip (shared, both flavors)', async () => {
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
	it('every sequence operator survives async roots and derived chains', async () => {
		const cases: Record<string, (q: Queryable<number>) => Queryable<number>> = {
			reverse: (q) => q.reverse(),
			append: (q) => q.append(9),
			prepend: (q) => q.prepend(0),
			skipWhile: (q) => q.skipWhile((x) => x < 2),
			takeWhile: (q) => q.takeWhile((x) => x > 1),
			skipLast: (q) => q.skipLast(1),
			takeLast: (q) => q.takeLast(2),
		}
		for (const [name, apply] of Object.entries(cases)) {
			const base = () => [1, 2, 3, 4]
			const plain = sync(base()).toArray() as unknown
			void plain
			const syncResult = (apply as unknown as (q: SyncQueryable<number>) => SyncQueryable<number>)(
				sync(base())
			).toArray()
			// async root
			const asyncPromise = apply(from(base())).toArray()
			expect(asyncPromise, name).to.be.instanceOf(Promise)
			// derived where/select chains keep the async flavor
			const derived = apply(
				from(base())
					.where((x) => x > 0)
					.select((x) => x)
			)
			const derivedPromise = derived.toArray()
			expect(derivedPromise, name).to.be.instanceOf(Promise)
			expect(await derivedPromise, name).to.deep.equal(syncResult)
			// async iteration over the async result
			const seen: number[] = []
			for await (const row of apply(from(base()))) seen.push(row)
			expect(seen, name).to.deep.equal(syncResult)
			// sync terminals stay plain values
			const syncTerm = (apply as unknown as (q: SyncQueryable<number>) => SyncQueryable<number>)(
				sync(base())
			).toArray()
			expect(Array.isArray(syncTerm), name).to.equal(true)
		}
		// chunk/zip/selectMany inference + flavor at runtime
		expect(await from([1, 2, 3, 4, 5]).chunk(2).toArray()).to.deep.equal([[1, 2], [3, 4], [5]])
		expect(from([1, 2, 3]).chunk(2).toArray()).to.be.instanceOf(Promise)
		const asyncZipRows: Promise<string[]> = from([1, 2, 3])
			.zip(['a', 'b'], (n, s) => `${n}${s}`)
			.toArray()
		expect(await asyncZipRows).to.deep.equal(['1a', '2b'])
		const syncZipRows: string[] = sync([1, 2, 3])
			.zip(['a', 'b'], (n, s) => `${n}${s}`)
			.toArray()
		expect(syncZipRows).to.deep.equal(['1a', '2b'])
		const asyncManyRows: Promise<string[]> = from([{ tags: ['a'] }, { tags: ['b', 'c'] }])
			.selectMany((x) => x.tags)
			.toArray()
		expect(await asyncManyRows).to.deep.equal(['a', 'b', 'c'])
		const syncManyRows: string[] = sync([{ tags: ['a'] }])
			.selectMany((x) => x.tags)
			.toArray()
		expect(syncManyRows).to.deep.equal(['a'])
		// ordering scenario from the spec delta
		const window = await from(users)
			.orderBy((u) => u.age)
			.skipWhile((u) => u.age < 30)
			.takeWhile((u) => u.age < 40)
			.toArray()
		expect(window.map((r) => r.name)).to.deep.equal(['Bob'])
		// partial predicates + empty inputs + unequal zip
		expect(await from(users).takeWhile({ name: 'Alice' }).toArray()).to.have.length(1)
		expect(await from(users).skipWhile({ name: 'Alice' }).toArray()).to.have.length(2)
		expect(
			await from([] as number[])
				.chunk(2)
				.toArray()
		).to.deep.equal([])
		expect(
			await from([] as number[])
				.reverse()
				.toArray()
		).to.deep.equal([])
		expect(
			await from([1])
				.zip([] as string[], (n, s) => `${n}${s}`)
				.toArray()
		).to.deep.equal([])
		// sync secondary inputs on the async flavor; async secondary rejects
		expect(
			await from([1, 2, 3])
				.zip(sync(['a', 'b']), (n, s) => `${n}${s}`)
				.toArray()
		).to.deep.equal(['1a', '2b'])
		expect(() => from([1]).zip(from(['a']) as never, (n, s) => `${n}${s as never}`)).to.throw(
			/not supported|not iterable/
		)
	})
	it('writable roots return actual async terminals (root + derived)', async () => {
		const rows = [{ id: 1 }, { id: 2 }, { id: 3 }]
		const target = MemStore.instance.from(rows)
		const rootPromise = target.append({ id: 4 }).toArray()
		expect(rootPromise, 'async root append terminal').to.be.instanceOf(Promise)
		expect(await rootPromise).to.deep.equal([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }])
		const chained = target.where((r) => r.id > 1).chunk(1)
		expect(chained.toArray()).to.be.instanceOf(Promise)
		expect(await target.takeWhile((r) => r.id < 3).toArray()).to.deep.equal([{ id: 1 }, { id: 2 }])
		expect(await target.zip([10, 20], (r, n) => r.id + n).toArray()).to.deep.equal([11, 22])
		// owner provenance + source non-mutation
		expect(target.append({ id: 9 }).owner).to.equal(target.owner)
		expect(rows).to.deep.equal([{ id: 1 }, { id: 2 }, { id: 3 }])
		// sync root stays plain
		const syncRows = [{ id: 1 }]
		const syncTarget = sync(syncRows)
		expect(Array.isArray(syncTarget.append({ id: 2 }).toArray())).to.equal(true)
	})
	it('Set insertion order, duplicate-preserving append/prepend, generator deferral', async () => {
		const set = new Set([3, 1, 2])
		expect(await from(set).reverse().toArray()).to.deep.equal([2, 1, 3])
		expect(await from(set).chunk(2).toArray()).to.deep.equal([[3, 1], [2]])
		expect(await from(set).append(1).toArray()).to.deep.equal([3, 1, 2, 1])
		expect(await from(set).prepend(3).toArray()).to.deep.equal([3, 3, 1, 2])
		expect([...set]).to.deep.equal([3, 1, 2])
		expect(
			sync([...set])
				.reverse()
				.toArray()
		).to.deep.equal([2, 1, 3])
		// generator: composition does not consume; execution is single-pass
		let pulled = 0
		function* tracked(): Generator<number> {
			for (const n of [1, 2, 3]) {
				pulled++
				yield n
			}
		}
		const pending = from(tracked()).append(4)
		expect(pulled).to.equal(0)
		expect(await pending.toArray()).to.deep.equal([1, 2, 3, 4])
		expect(await pending.toArray()).to.deep.equal([4]) // single-pass: upstream exhausted, append still yields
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
		// [Symbol.iterator] on the sync pipeline (DirectQueryable), per task 1.2:
		const filtered = from(users).where((u) => u.age > 25)
		const sync = (filtered as unknown as { syncQueryable: DirectQueryable<(typeof users)[number]> })
			.syncQueryable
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
