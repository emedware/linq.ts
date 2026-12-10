import { expect } from 'chai'
import { from } from '../src'
import '@linq.ts/core/mem-order'

interface User {
	id: number
	name: string
	age: number
	email: string
}

// Test data
const users: User[] = [
	{ id: 1, name: 'Alice', age: 25, email: 'alice@example.com' },
	{ id: 2, name: 'Bob', age: 30, email: 'bob@example.com' },
	{ id: 3, name: 'Charlie', age: 20, email: 'charlie@example.com' },
	{ id: 4, name: 'David', age: 35, email: 'david@example.com' },
]

describe('LINQ-style query system', () => {
	describe('Basic filtering and projection', () => {
		it('should filter users by age and project specific fields', async () => {
			const results = await from(users)
				.where((u) => u.age > 25)
				.select((u) => ({ name: u.name, age: u.age }))
				.toArray()

			expect(results).to.deep.equal([
				{ name: 'Bob', age: 30 },
				{ name: 'David', age: 35 },
			])
		})
	})

	describe('Chaining multiple operations', () => {
		it('should filter by multiple conditions and transform the results', async () => {
			const results = await from(users)
				.where((u) => u.age > 20)
				.where((u) => u.name.startsWith('A'))
				.select((u) => ({
					id: u.id,
					name: u.name.toUpperCase(),
					isAdult: u.age >= 18,
				}))
				.toArray()

			expect(results).to.deep.equal([
				{
					id: 1,
					name: 'ALICE',
					isAdult: true,
				},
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
	})

	describe('First result retrieval', () => {
		it('should return the first matching user', async () => {
			const result = await from(users)
				.where((u) => u.age > 30)
				.first()

			expect(result).to.deep.equal({
				id: 4,
				name: 'David',
				age: 35,
				email: 'david@example.com',
			})
		})

		it('should throw when no matches are found (firstOrDefault returns null)', async () => {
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
	})

	describe('Empty source handling', () => {
		it('should handle empty arrays correctly', async () => {
			const results = await from([])
				.where(() => true)
				.toArray()

			expect(results).to.deep.equal([])
		})
	})
	describe('string operations', () => {
		it('should handle string operations correctly', async () => {
			const results = await from(users)
				.where((u) => u.name.startsWith('A'))
				.toArray()

			expect(results).to.deep.equal([{ id: 1, name: 'Alice', age: 25, email: 'alice@example.com' }])
		})
		it('should concatenate strings', async () => {
			const results = await from(users)
				.select((u) => ({
					// TODO: analyze `${..}` strings
					email: `${u.name} ${u.email}`,
				}))
				.toArray()

			expect(results).to.deep.equal([
				{ email: 'Alice alice@example.com' },
				{ email: 'Bob bob@example.com' },
				{ email: 'Charlie charlie@example.com' },
				{ email: 'David david@example.com' },
			])
		})
	})
})
