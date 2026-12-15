import { expect } from 'chai'
import '../src/mem-delete'
import '../src/mem-insert'
import '../src/mem-merge'
import '../src/mem-transaction'
import '../src/mem-update'
import { MemStore, MemTable } from '../src/mem'
import { MemQueryable } from '../src/mem-linq'
import type { Queryable } from '../src/query'

interface Child {
	id: number
	name: string
	age: number
	gifts: number
	dept?: string | null
}

async function throwsWith(fn: () => Promise<unknown>, part: string): Promise<void> {
	try {
		await fn()
	} catch (e) {
		expect(String((e as Error)?.message ?? e)).to.contain(part)
		return
	}
	expect.fail(`expected error containing: ${part}`)
}

function setup() {
	const cud = MemStore.instance
	const rows: Child[] = [
		{ id: 1, name: 'a', age: 11, gifts: 1, dept: 'HR' },
		{ id: 2, name: 'b', age: 9, gifts: 2, dept: null },
		{ id: 3, name: 'c', age: 12, gifts: 3, dept: 'HR' },
	]
	const t = cud.from(rows)
	return { cud, rows, t }
}

describe('mem-crud', () => {
	it('writes and queries a Set backing store, including staged transactions', async () => {
		const cud = MemStore.instance
		const rows = new Set<Child>([{ id: 1, name: 'a', age: 11, gifts: 1 }])
		const target = cud.from(rows)
		expect(
			await cud.execute(target, { kind: 'insert', rows: [{ id: 2, name: 'b', age: 9, gifts: 2 }] })
		).to.equal(1)
		expect(
			await cud.execute(target, { kind: 'update', match: { id: 1 }, patch: { gifts: 3 } })
		).to.equal(1)
		expect(await target.count()).to.equal(2)
		const trx = await cud.beginTransaction()
		await trx.execute(target, { kind: 'delete', match: { id: 2 } })
		expect(await trx.query(target).count()).to.equal(1)
		expect(rows.size).to.equal(2)
		await trx.commit()
		expect([...rows].map((row) => row.id)).to.deep.equal([1])
	})
	it('root exposes owner/handle; chains are plain queryables', async () => {
		const { cud, t } = setup()
		expect(t.owner).to.equal(cud)
		expect(t.handle).to.equal((t as MemTable<Child>).rows)
		const chained = t.where((c) => c.age > 10)
		expect(chained).to.be.instanceOf(MemQueryable)
		expect((chained as Queryable<Child>).owner).to.equal(cud)
		expect(await chained.toArray()).to.have.length(2)
	})

	it('rejects cross-owner targets', async () => {
		const a = MemStore.instance
		const foreignOwner = {} as MemStore
		const tb = new MemTable<Child>([], foreignOwner)
		await throwsWith(
			() => a.execute(tb, { kind: 'insert', rows: [{ id: 1, name: 'x', age: 1, gifts: 0 }] }),
			'another CUD executor'
		)
		expect(tb.rows).to.deep.equal([])
	})

	it('insert count vs returning clones', async () => {
		const { cud, rows, t } = setup()
		expect(
			await cud.execute(t, { kind: 'insert', rows: [{ id: 4, name: 'd', age: 5, gifts: 0 }] })
		).to.equal(1)
		expect(rows).to.have.length(4)
		const returned = await cud.executeReturning(t, {
			kind: 'insert',
			rows: [{ id: 5, name: 'e', age: 6, gifts: 0 }],
		})
		expect(returned).to.have.length(1)
		;(returned[0] as Child).name = 'MUT'
		expect(rows[4].name).to.equal('e')
	})

	it('update from current value via predicate + function patch', async () => {
		const { cud, rows, t } = setup()
		const out = await cud.executeReturning(t, {
			kind: 'update',
			match: (c) => c.age > 10,
			patch: (c) => ({ gifts: c.gifts + 1 }),
		})
		expect(out).to.have.length(2)
		expect(rows.find((r) => r.id === 1)!.gifts).to.equal(2)
		expect(rows.find((r) => r.id === 3)!.gifts).to.equal(4)
		expect(rows.find((r) => r.id === 2)!.gifts).to.equal(2)
	})

	it('partial match ignores undefined, matches null', async () => {
		const { cud, t } = setup()
		const n = await cud.execute(t, {
			kind: 'update',
			match: { dept: null, name: undefined as unknown as string },
			patch: { gifts: 99 },
		})
		expect(n).to.equal(1)
		expect((await t.where((c) => c.gifts === 99).toArray()).map((r) => r.id)).to.deep.equal([2])
	})

	it('empty partial match needs allowFullTable', async () => {
		const { cud, t } = setup()
		await throwsWith(
			() => cud.execute(t, { kind: 'update', match: {}, patch: { gifts: 0 } }),
			'allowFullTable'
		)
		await throwsWith(() => cud.execute(t, { kind: 'delete', match: {} }), 'allowFullTable')
		expect(await cud.execute(t, { kind: 'delete', match: {}, allowFullTable: true })).to.equal(3)
	})

	it('delete returning gives pre-delete snapshots', async () => {
		const { cud, rows, t } = setup()
		const removed = await cud.executeReturning(t, { kind: 'delete', match: (c) => c.age > 10 })
		expect(removed.map((r) => r.id)).to.deep.equal([1, 3])
		expect(rows.map((r) => r.id)).to.deep.equal([2])
	})

	it('upsert hit patches, miss appends supplied insert row', async () => {
		const { cud, rows, t } = setup()
		const hit = await cud.execute(t, {
			kind: 'upsert',
			match: { id: 1 },
			insert: { id: 1, name: 'n', age: 1, gifts: 0 },
			patch: { name: 'a2' },
		})
		expect(hit).to.equal(1)
		expect(rows).to.have.length(3)
		expect(rows.find((r) => r.id === 1)!.name).to.equal('a2')
		const miss = await cud.execute(t, {
			kind: 'upsert',
			match: { id: 9 },
			insert: { id: 9, name: 'n', age: 7, gifts: 0 },
			patch: { name: 'ignored' },
		})
		expect(miss).to.equal(1)
		expect(rows).to.have.length(4)
		expect(rows[3]).to.deep.equal({ id: 9, name: 'n', age: 7, gifts: 0 })
	})

	it('expected one rejects zero/multi before mutation', async () => {
		const { cud, rows, t } = setup()
		await throwsWith(
			() =>
				cud.execute(t, {
					kind: 'update',
					match: (c) => c.dept === 'HR',
					patch: { gifts: 0 },
					expected: 'one',
				}),
			'one'
		)
		await throwsWith(
			() => cud.execute(t, { kind: 'delete', match: { id: 99 }, expected: 'one' }),
			'one'
		)
		expect(rows.map((r) => r.gifts)).to.deep.equal([1, 2, 3])
		expect(rows).to.have.length(3)
	})

	it('throwing patch leaves array untouched', async () => {
		const { cud, rows, t } = setup()
		await throwsWith(
			() =>
				cud.execute(t, {
					kind: 'update',
					match: (c) => c.age > 0,
					patch: (c) => {
						if (c.id === 2) throw new Error('boom')
						return { gifts: 0 }
					},
				}),
			'boom'
		)
		expect(rows.map((r) => r.gifts)).to.deep.equal([1, 2, 3])
	})

	it('callbacks cannot mutate stored rows before throwing', async () => {
		const { cud, rows, t } = setup()
		await throwsWith(
			() =>
				cud.execute(t, {
					kind: 'update',
					match: (c) => {
						c.gifts = 99
						throw new Error('match failed')
					},
					patch: { gifts: 0 },
				}),
			'match failed'
		)
		await throwsWith(
			() =>
				cud.execute(t, {
					kind: 'update',
					match: { id: 1 },
					patch: (c) => {
						c.gifts = 99
						throw new Error('patch failed')
					},
				}),
			'patch failed'
		)
		expect(rows.map((r) => r.gifts)).to.deep.equal([1, 2, 3])
	})

	it('transaction commit swaps, rollback discards, settled rejects', async () => {
		const { cud, rows, t } = setup()
		const trx = await cud.beginTransaction()
		expect(trx.owner).to.equal(cud.owner)
		await trx.execute(t, { kind: 'insert', rows: [{ id: 9, name: 'n', age: 1, gifts: 0 }] })
		expect(rows).to.have.length(3)
		expect(await trx.query(t).count()).to.equal(4)
		expect(await t.count()).to.equal(3)
		await trx.commit()
		expect(rows).to.have.length(4)
		await throwsWith(
			() => trx.execute(t, { kind: 'delete', match: {}, allowFullTable: true }),
			'committed or rolled back'
		)
		const trx2 = await cud.beginTransaction()
		await trx2.execute(t, { kind: 'insert', rows: [{ id: 10, name: 'm', age: 1, gifts: 0 }] })
		await trx2.rollback()
		expect(rows).to.have.length(4)
	})

	it('scoped sequence ops stay guarded after settlement', async () => {
		const { cud, rows, t } = setup()
		const trx = await cud.beginTransaction()
		const scoped = trx.query(t)
		expect(await scoped.append(rows[0]).count()).to.equal(4)
		await trx.commit()
		await throwsWith(() => scoped.append(rows[0]).toArray(), 'settled')
		await throwsWith(() => scoped.chunk(2).toArray(), 'settled')
		await throwsWith(() => scoped.zip([1], (r, n) => r.id + n).toArray(), 'settled')
	})
})
