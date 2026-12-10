import { expect } from 'chai'
import { from } from '../src/sync'
import '@linq.ts/core/mem-order'

describe('sync ordering composition', () => {
	const rows = [
		{ id: 1, group: 2, rank: 1 },
		{ id: 2, group: 1, rank: 1 },
		{ id: 3, group: 1, rank: 2 },
	]

	it('combines ascending and descending keys without changing the parent', () => {
		const parent = from(rows).orderBy((row) => row.group)
		expect(
			parent
				.thenByDescending((row) => row.rank)
				.toArray()
				.map((row) => row.id)
		).to.deep.equal([3, 2, 1])
		expect(parent.toArray().map((row) => row.id)).to.deep.equal([2, 3, 1])
		expect(
			from(rows)
				.orderByDescending((row) => row.group)
				.thenBy((row) => row.rank)
				.toArray()
				.map((row) => row.id)
		).to.deep.equal([1, 2, 3])
	})

	it('replaces earlier ordering and permits thenBy without a preceding order', () => {
		expect(
			from(rows)
				.orderBy((row) => row.group)
				.orderByDescending((row) => row.id)
				.toArray()
				.map((row) => row.id)
		).to.deep.equal([3, 2, 1])
		expect(
			from(rows)
				.thenBy((row) => row.group)
				.toArray()
				.map((row) => row.id)
		).to.deep.equal([2, 3, 1])
		expect(
			from(rows)
				.thenByDescending((row) => row.id)
				.toArray()
				.map((row) => row.id)
		).to.deep.equal([3, 2, 1])
	})
})
