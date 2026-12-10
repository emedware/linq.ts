import { expect } from 'chai'
import { from } from '../src'
import '@linq.ts/core/mem-order'
import '../src/mem-set'
import '../src/mem-join'
import '../src/mem-aggregate'
import '../src/mem-sequence'

interface User {
	id: number
	name: string
	age: number
	email: string
}

interface Dept {
	name: string
	budget: number
}

describe('MemQueryable', () => {
	const users: User[] = [
		{ id: 1, name: 'Alice', age: 25, email: 'alice@example.com' },
		{ id: 2, name: 'Bob', age: 30, email: 'bob@example.com' },
		{ id: 3, name: 'Charlie', age: 20, email: 'charlie@example.com' },
		{ id: 4, name: 'David', age: 35, email: 'david@example.com' },
	]

	describe('Basic filtering and projection', () => {
		it('should filter users by age', async () => {
			const results = await from(users)
				.where((u) => u.age > 25)
				.toArray()

			expect(results).to.deep.equal([
				{ id: 2, name: 'Bob', age: 30, email: 'bob@example.com' },
				{ id: 4, name: 'David', age: 35, email: 'david@example.com' },
			])
		})

		it('should project specific fields', async () => {
			const results = await from(users)
				.select((u) => ({ a: u.name, b: u.age }))
				.toArray()

			expect(results).to.deep.equal([
				{ a: 'Alice', b: 25 },
				{ a: 'Bob', b: 30 },
				{ a: 'Charlie', b: 20 },
				{ a: 'David', b: 35 },
			])
		})
	})

	describe('Ordering', () => {
		it('should order by a single field', async () => {
			const results = await from(users)
				.orderBy((u) => u.age)
				.toArray()

			expect(results).to.deep.equal([
				{ id: 3, name: 'Charlie', age: 20, email: 'charlie@example.com' },
				{ id: 1, name: 'Alice', age: 25, email: 'alice@example.com' },
				{ id: 2, name: 'Bob', age: 30, email: 'bob@example.com' },
				{ id: 4, name: 'David', age: 35, email: 'david@example.com' },
			])
		})

		it('should order by a single field in descending order', async () => {
			const results = await from(users)
				.orderByDescending((u) => u.age)
				.toArray()

			expect(results).to.deep.equal([
				{ id: 4, name: 'David', age: 35, email: 'david@example.com' },
				{ id: 2, name: 'Bob', age: 30, email: 'bob@example.com' },
				{ id: 1, name: 'Alice', age: 25, email: 'alice@example.com' },
				{ id: 3, name: 'Charlie', age: 20, email: 'charlie@example.com' },
			])
		})

		it('should order by a transformed field', async () => {
			const results = await from(users)
				.orderBy((u) => u.name.toUpperCase())
				.toArray()

			expect(results).to.deep.equal([
				{ id: 1, name: 'Alice', age: 25, email: 'alice@example.com' },
				{ id: 2, name: 'Bob', age: 30, email: 'bob@example.com' },
				{ id: 3, name: 'Charlie', age: 20, email: 'charlie@example.com' },
				{ id: 4, name: 'David', age: 35, email: 'david@example.com' },
			])
		})

		it('should combine ordering with other operations', async () => {
			const results = await from(users)
				.where((u) => u.age > 20)
				.orderBy((u) => u.name)
				.select((u) => ({ name: u.name, age: u.age }))
				.toArray()

			expect(results).to.deep.equal([
				{ name: 'Alice', age: 25 },
				{ name: 'Bob', age: 30 },
				{ name: 'David', age: 35 },
			])
		})
	})

	describe('Paging, distinct, multi-key ordering', () => {
		const ordered: User[] = [
			{ id: 1, name: 'Alice', age: 25, email: 'alice@example.com' },
			{ id: 2, name: 'Bob', age: 25, email: 'bob@example.com' },
			{ id: 3, name: 'Charlie', age: 30, email: 'charlie@example.com' },
			{ id: 4, name: 'David', age: 30, email: 'david@example.com' },
		]

		it('pages over the ordered sequence', async () => {
			const results = await from(ordered)
				.orderBy((u) => u.age)
				.skip(1)
				.take(2)
				.toArray()
			expect(results.map((u) => u.name)).to.deep.equal(['Bob', 'Charlie'])
		})

		it('accumulates take() to the tighter bound', async () => {
			const results = await from(ordered).take(3).take(2).toArray()
			expect(results).to.have.length(2)
		})

		it('rejects negative skip/take', async () => {
			expect(() => from(ordered).skip(-1)).to.throw(/skip\(n\) requires a non-negative integer/)
			expect(() => from(ordered).take(-1)).to.throw(/take\(n\) requires a non-negative integer/)
		})

		it('deduplicates by value equality regardless of key order', async () => {
			const results = await from([
				{ b: 1, a: 2 },
				{ a: 2, b: 1 },
				{ a: 2, b: 2 },
			])
				.distinct()
				.toArray()
			expect(results).to.deep.equal([
				{ b: 1, a: 2 },
				{ a: 2, b: 2 },
			])
		})

		it('orders stably by successive keys', async () => {
			const results = await from(ordered)
				.orderBy((u) => u.age)
				.thenBy((u) => u.name)
				.toArray()
			expect(results.map((u) => u.name)).to.deep.equal(['Alice', 'Bob', 'Charlie', 'David'])
		})

		it('resets the chain on a fresh orderBy', async () => {
			const results = await from(ordered)
				.orderBy((u) => u.age)
				.thenBy((u) => u.name)
				.orderBy((u) => u.id)
				.orderByDescending((u) => u.id)
				.toArray()
			expect(results.map((u) => u.id)).to.deep.equal([4, 3, 2, 1])
		})

		it('thenByDescending sorts the second key descending', async () => {
			const results = await from(ordered)
				.orderBy((u) => u.age)
				.thenByDescending((u) => u.name)
				.toArray()
			expect(results.map((u) => u.name)).to.deep.equal(['Bob', 'Alice', 'David', 'Charlie'])
		})
	})

	describe('Joins', () => {
		const users: User[] = [
			{ id: 1, name: 'Alice', age: 25, email: 'alice@example.com' },
			{ id: 2, name: 'Bob', age: 30, email: 'bob@example.com' },
		]
		const depts: Dept[] = [
			{ name: 'alice@example.com', budget: 100 },
			{ name: 'nobody@example.com', budget: 50 },
		]

		it('inner-joins matched pairs through the result selector', async () => {
			const results = await from(users)
				.join(
					depts,
					(u) => u.email,
					(d) => d.name,
					(u, d) => ({ user: u.name, budget: d!.budget })
				)
				.toArray()
			expect(results).to.deep.equal([{ user: 'Alice', budget: 100 }])
		})

		it('left-join preserves unmatched outers with null inner', async () => {
			const results = await from(users)
				.join(
					depts,
					(u) => u.email,
					(d) => d.name,
					(u, d) => ({ user: u.name, budget: d?.budget ?? null }),
					'left'
				)
				.toArray()
			expect(results).to.deep.equal([
				{ user: 'Alice', budget: 100 },
				{ user: 'Bob', budget: null },
			])
		})

		it('matches on structural keys and fans out multiple matches', async () => {
			const results = await from([{ k: { a: 1 } }])
				.join(
					[{ k: { a: 1 } }, { k: { a: 1 } }],
					(o) => o.k,
					(i) => i.k,
					(_o, i) => ({ ok: true, other: i !== null })
				)
				.toArray()
			expect(results).to.have.length(2)
		})

		it('rejects joining a live async provider in memory', async () => {
			const fake = { toArray: async () => [] } as any
			expect(() =>
				from(users).join(
					fake,
					(u) => u.id,
					(x: any) => x.id,
					(u) => ({ u })
				)
			).to.throw(/not supported/)
		})
	})

	describe('Enhanced aggregations', () => {
		const aggUsers: User[] = [
			{ id: 1, name: 'Alice', age: 25, email: 'alice@example.com' },
			{ id: 2, name: 'Bob', age: 30, email: 'bob@example.com' },
		]

		it('counts with an optional predicate', async () => {
			expect(await from(aggUsers).count()).to.equal(2)
			expect(await from(aggUsers).count((u) => u.age > 26)).to.equal(1)
		})

		it('aggregates over the paginated window', async () => {
			const q = from(aggUsers)
				.orderBy((u) => u.age)
				.skip(1)
			expect(await q.sum((u) => u.age)).to.equal(30)
			expect(await q.count()).to.equal(1)
		})
	})

	describe('First and defaultIfEmpty', () => {
		it('should get first user', async () => {
			const result = await from(users).first()
			expect(result).to.deep.equal(users[0])
		})

		it('should throw for empty query (firstOrDefault returns null)', async () => {
			let err: unknown = null
			try {
				await from(users)
					.where((u) => u.age > 100)
					.first()
			} catch (e) {
				err = e
			}
			expect((err as Error)?.message).to.match(/no elements/)
			expect(
				await from(users)
					.where((u) => u.age > 100)
					.firstOrDefault()
			).to.be.null
		})

		it('should return default value for empty query', async () => {
			const defaultUser: User = { id: 0, name: 'Default', age: 0, email: 'default@example.com' }
			const result = await from(users)
				.where((u) => u.age > 100)
				.defaultIfEmpty(defaultUser)
				.toArray()
			expect(result).to.deep.equal([defaultUser])
		})
	})
})
