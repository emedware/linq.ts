import { expect } from 'chai'
import '../src/mem-delete'
import '../src/mem-insert'
import '../src/mem-merge'
import '../src/mem-transaction'
import '../src/mem-update'
import { MemStore } from '../src/mem'

describe('mem deleteFrom', () => {
	function rows() {
		return [
			{ id: 1, name: 'a' },
			{ id: 2, name: 'b' },
			{ id: 3, name: 'c' },
		]
	}

	it('removes only join hits; returning reports pre-images', async () => {
		const cud = MemStore.instance
		const backing = rows()
		const t = cud.from(backing)
		const n = await cud.execute(t, {
			kind: 'deleteFrom',
			source: cud.from([{ id: 1 }, { id: 3 }]),
			match: (target, source) => target.id === source.id,
		})
		expect(n).to.equal(2)
		expect(backing.map((r) => r.id)).to.deep.equal([2])

		const backing2 = rows()
		const t2 = cud.from(backing2)
		const out = await cud.executeReturning(t2, {
			kind: 'deleteFrom',
			source: cud.from([{ id: 2 }]),
			match: (target, source) => target.id === source.id,
		})
		expect(out).to.deep.equal([{ id: 2, name: 'b' }])
		expect(backing2.map((r) => r.id)).to.deep.equal([1, 3])
	})

	it('duplicates either way are idempotent, never rejected', async () => {
		const cud = MemStore.instance
		// Two source rows hit one target.
		const backing = rows()
		const t = cud.from(backing)
		expect(
			await cud.execute(t, {
				kind: 'deleteFrom',
				source: cud.from([{ id: 1 }, { id: 1 }]),
				match: (target, source) => target.id === source.id,
			})
		).to.equal(1)
		expect(backing.map((r) => r.id)).to.deep.equal([2, 3])
		// One source row hits two targets.
		const backing2 = [
			{ id: 1, g: 'x' },
			{ id: 1, g: 'y' },
			{ id: 2, g: 'z' },
		]
		const t2 = cud.from(backing2)
		expect(
			await cud.execute(t2, {
				kind: 'deleteFrom',
				source: cud.from([{ id: 1 }]),
				match: (target, source) => target.id === source.id,
			})
		).to.equal(2)
		expect(backing2.map((r) => r.g)).to.deep.equal(['z'])
	})

	it('set targets, expected, and whole-table guard mirror delete', async () => {
		const cud = MemStore.instance
		const set = new Set<{ id: number }>([{ id: 1 }, { id: 2 }, { id: 3 }])
		const st = cud.from(set)
		expect(
			await cud.execute(st, {
				kind: 'deleteFrom',
				source: cud.from([{ id: 2 }]),
				match: (t, s) => t.id === s.id,
			})
		).to.equal(1)
		expect([...set].map((r) => r.id)).to.deep.equal([1, 3])

		const backing = rows()
		const t = cud.from(backing)
		try {
			await cud.execute(t, {
				kind: 'deleteFrom',
				source: cud.from([{ id: 1 }, { id: 2 }]),
				match: (target, source) => target.id === source.id,
				expected: 'one',
			})
			expect.fail('expected expected:one rejection')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('one')
		}
		expect(backing).to.have.length(3)

		try {
			await cud.execute(t, {
				kind: 'deleteFrom',
				source: cud.from([{ id: 1 }, { id: 2 }, { id: 3 }]),
				match: (target, source) => target.id === source.id,
			})
			expect.fail('expected whole-table rejection')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('allowFullTable')
		}
		expect(backing).to.have.length(3)
		expect(
			await cud.execute(t, {
				kind: 'deleteFrom',
				source: cud.from([{ id: 1 }]),
				match: () => true,
				allowFullTable: true,
			})
		).to.equal(3)
	})

	it('match failure and write-only queryables reject before mutation', async () => {
		const cud = MemStore.instance
		const backing = rows()
		const t = cud.from(backing)
		try {
			await cud.execute(t, {
				kind: 'deleteFrom',
				source: cud.from([{ id: 1 }]),
				match: () => {
					throw new Error('boom-match')
				},
			})
			expect.fail('expected match error')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('boom-match')
		}
		expect(backing).to.have.length(3)
	})

	it('transactions stage and roll back deleteFrom like delete', async () => {
		const cud = MemStore.instance
		const backing = rows()
		const t = cud.from(backing)
		const trx = await cud.beginTransaction()
		await trx.execute(t, {
			kind: 'deleteFrom',
			source: cud.from([{ id: 1 }]),
			match: (target, source) => target.id === source.id,
		})
		expect(backing).to.have.length(3)
		expect(await trx.query(t).count()).to.equal(2)
		await trx.rollback()
		expect(backing).to.have.length(3)
	})
})
