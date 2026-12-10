import { expect } from 'chai'
import { from } from '../src'
import '@linq.ts/core/mem-order'

// Characterization of array-laziness bugs on the eager tree (gate 1.2).
// - skip.where double-applies the window (FAIL before fix)
// - where.take(1) evaluates predicate over all rows (FAIL before fix: 4 calls, want 1)
describe('array-laziness characterization', () => {
	const rows = [
		{ name: 'A', age: 10 },
		{ name: 'B', age: 20 },
		{ name: 'C', age: 30 },
		{ name: 'D', age: 40 },
	]

	it('applies skip once when where follows (call-order single application)', async () => {
		const results = await from(rows)
			.orderBy((r) => r.age)
			.skip(1)
			.where((r) => r.age > 0)
			.toArray()
		expect(results.map((r) => r.name)).to.deep.equal(['B', 'C', 'D'])
	})

	it('preserves the skip window through select', async () => {
		const results = await from(rows)
			.orderBy((r) => r.age)
			.skip(1)
			.select((r) => ({ n: r.name }))
			.toArray()
		expect(results).to.deep.equal([{ n: 'B' }, { n: 'C' }, { n: 'D' }])
	})

	it('short-circuits where.take(1) to a single predicate call', async () => {
		let calls = 0
		const results = await from(rows)
			.where((r) => {
				calls++
				return r.age > 0
			})
			.take(1)
			.toArray()
		expect(results).to.have.length(1)
		expect(calls).to.equal(1)
	})

	it('short-circuits first() to a single predicate call', async () => {
		let calls = 0
		const result = await from(rows)
			.where((r) => {
				calls++
				return r.age > 0
			})
			.first()
		expect(result).to.deep.equal({ name: 'A', age: 10 })
		expect(calls).to.equal(1)
	})

	it('invokes count(predicate) once per row with no double application', async () => {
		let calls = 0
		const n = await from(rows)
			.orderBy((r) => r.age)
			.skip(1)
			.count((r) => {
				calls++
				return r.age > 0
			})
		expect(n).to.equal(3)
		expect(calls).to.equal(3)
	})

	it('re-pulls from a mutated root on second enumeration', async () => {
		const mutable = [...rows]
		const q = from(mutable).where((r) => r.age > 0)
		expect((await q.toArray()).map((r) => r.name)).to.deep.equal(['A', 'B', 'C', 'D'])
		mutable.push({ name: 'E', age: 50 })
		expect((await q.toArray()).map((r) => r.name)).to.deep.equal(['A', 'B', 'C', 'D', 'E'])
	})

	it('does not conflate take bounds across terminals (take.take)', async () => {
		const results = await from(rows).take(3).take(2).toArray()
		expect(results).to.have.length(2)
	})
})
