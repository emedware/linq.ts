import { expect } from 'chai'
import { from, SyncMemStore } from '../src/sync'
import { from as readFrom } from '../src/sync-read'
import { isTable } from '../src/table-brand'
import { SyncWriteOnlyQueryable } from '../src/write-only-sync'

describe('compiled sync read roots', () => {
	it('creates read-only views for arrays and Sets while normal roots stay tables', () => {
		for (const source of [[1, 2, 3], new Set([1, 2, 3])]) {
			const read = readFrom(source)
			expect(isTable(read)).to.equal(false)
			expect((read as unknown as { insert?: unknown }).insert).to.equal(undefined)
			expect(read.owner).to.equal(SyncMemStore.instance)
			expect(read.where((n) => n > 1).toArray()).to.deep.equal([2, 3])
			expect(isTable(from(source))).to.equal(true)
		}
	})

	it('passes existing queryables and table roots through with identity and provenance intact', () => {
		const table = from([{ n: 1 }])
		const query = table.where((row) => row.n > 0)
		expect(readFrom(table)).to.equal(table)
		expect(readFrom(query)).to.equal(query)
		expect(readFrom(table).owner).to.equal(table.owner)
	})

	it('keeps iterable liveness and one-shot generator behavior', () => {
		const rows = [1]
		const read = readFrom(rows)
		rows.push(2)
		expect(read.toArray()).to.deep.equal([1, 2])
		expect(read.toArray()).to.deep.equal([1, 2])
		function* once() {
			yield 1
			yield 2
		}
		const generator = readFrom(once())
		expect(generator.toArray()).to.deep.equal([1, 2])
		expect(generator.toArray()).to.deep.equal([])
	})

	it('rejects invalid and write-only sources without executing commands', () => {
		for (const source of ['abc', null, undefined, {}])
			expect(() => readFrom(source as never)).to.throw('non-string Iterable')
		let runs = 0
		const command = new SyncWriteOnlyQueryable<number>({
			runCount() {
				runs++
				return 0
			},
			runRows() {
				runs++
				return []
			},
		})
		expect(() => readFrom(command)).to.throw('write-only')
		expect(runs).to.equal(0)
	})
})
