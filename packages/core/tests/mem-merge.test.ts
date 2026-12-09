import { expect } from 'chai'
import '../src/mem-cud'
import { MemStore } from '../src/mem'

interface Row {
	id: number
	name: string
	gifts: number
}

interface Agg {
	id: number
	total: number
}

function setup() {
	const cud = MemStore.instance
	const rows: Row[] = [
		{ id: 1, name: 'a', gifts: 1 },
		{ id: 2, name: 'b', gifts: 2 },
	]
	const t = cud.from(rows)
	return { cud, rows, t }
}

function srcRows(cud: MemStore, rows: Agg[]) {
	return cud.from(rows)
}

describe('mem mergeFrom', () => {
	it('keeps provider ownership on query views and transaction views', async () => {
		const { cud, t } = setup()
		expect(cud.from([{ id: 1 }]).where((row) => row.id === 1).owner).to.equal(cud)
		expect(cud.range(1, 2).owner).to.equal(cud)
		expect(cud.repeat(1, 2).owner).to.equal(cud)
		expect(cud.empty<number>().owner).to.equal(cud)
		const transaction = await cud.beginTransaction()
		expect(transaction.query(t).owner).to.equal(cud)
		await transaction.rollback()
	})

	it('preserves existing array row references during merge', async () => {
		const { cud, rows, t } = setup()
		const first = rows[0]
		const second = rows[1]
		await cud.execute(t, {
			kind: 'mergeFrom',
			source: cud.from([{ id: 1, total: 10 }]),
			match: (target, source) => target.id === source.id,
			whenMatched: (_target, source) => ({ gifts: source.total }),
		})
		expect(rows[0]).to.equal(first)
		expect(rows[1]).to.equal(second)
		expect(first.gifts).to.equal(10)
	})
	it('update only: matched patched, unmatched ignored', async () => {
		const { cud, rows, t } = setup()
		const n = await cud.execute(t, {
			kind: 'mergeFrom',
			source: srcRows(cud, [
				{ id: 1, total: 10 },
				{ id: 9, total: 99 },
			]),
			match: (target, source) => target.id === source.id,
			whenMatched: (_target, source) => ({ gifts: source.total }),
		})
		expect(n).to.equal(1)
		expect(rows.map((r) => r.gifts)).to.deep.equal([10, 2])
	})

	it('insert only: unmatched inserted, matched ignored', async () => {
		const { cud, rows, t } = setup()
		const n = await cud.execute(t, {
			kind: 'mergeFrom',
			source: srcRows(cud, [
				{ id: 1, total: 10 },
				{ id: 9, total: 99 },
			]),
			match: (target, source) => target.id === source.id,
			whenNotMatched: (source) => ({ id: source.id, name: 'n', gifts: source.total }),
		})
		expect(n).to.equal(1)
		expect(rows.map((r) => r.id)).to.deep.equal([1, 2, 9])
	})

	it('both actions via grouped source; returning reports both rows', async () => {
		const { cud, t } = setup()
		const mk = () =>
			cud
				.from([
					{ id: 1, gifts: 11 },
					{ id: 1, gifts: 12 },
					{ id: 3, gifts: 30 },
				])
				.groupBy(
					(r) => r.id,
					(key, g) => ({ id: key, total: g.sum((x) => x.gifts) })
				)
		const n = await cud.execute(t, {
			kind: 'mergeFrom',
			source: mk(),
			match: (target, s) => target.id === (s as unknown as Agg).id,
			whenMatched: (_t, s) => ({ gifts: (s as unknown as Agg).total }),
			whenNotMatched: (s) => ({
				id: (s as unknown as Agg).id,
				name: 'n',
				gifts: (s as unknown as Agg).total,
			}),
		})
		expect(n).to.equal(2)
		expect(await t.count()).to.equal(3)
		const out = await cud.executeReturning(t, {
			kind: 'mergeFrom',
			source: mk(),
			match: (target, s) => target.id === (s as unknown as Agg).id,
			whenMatched: (_t, s) => ({ gifts: (s as unknown as Agg).total }),
			whenNotMatched: (s) => ({
				id: (s as unknown as Agg).id,
				name: 'n',
				gifts: (s as unknown as Agg).total,
			}),
		})
		expect(out).to.have.length(2)
		expect(out.map((r) => r.id)).to.deep.equal([1, 3])
	})

	it('duplicate matches in either direction reject without changing the target', async () => {
		const { cud, rows, t } = setup()
		try {
			await cud.execute(t, {
				kind: 'mergeFrom',
				source: srcRows(cud, [
					{ id: 1, total: 1 },
					{ id: 1, total: 2 },
				]),
				match: (target, source) => target.id === source.id,
				whenMatched: () => ({ gifts: 0 }),
			})
			expect.fail('expected duplicate-source rejection')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('multiple source rows')
		}
		expect(rows.map((r) => r.gifts)).to.deep.equal([1, 2])

		describe('mem mergeFrom atomicity + sets + transactions', () => {
			it('throwing actions leave backing collections unchanged', async () => {
				for (const backing of ['array', 'set'] as const) {
					const cud = MemStore.instance
					const base: Row[] = [
						{ id: 1, name: 'a', gifts: 1 },
						{ id: 2, name: 'b', gifts: 2 },
					]
					const rows = backing === 'set' ? new Set<Row>(base) : [...base]
					const t = cud.from(rows)
					try {
						await cud.execute(t, {
							kind: 'mergeFrom',
							source: cud.from([
								{ id: 1, total: 10 },
								{ id: 2, total: 20 },
							]),
							match: (target, source) => target.id === source.id,
							whenMatched: (_target, source) => {
								if (source.id === 2) throw new Error('boom')
								return { gifts: source.total }
							},
						})
						expect.fail('expected action error')
					} catch (e) {
						expect(String((e as Error).message)).to.contain('boom')
					}
					expect([...(rows as Iterable<Row>)].map((r) => r.gifts)).to.deep.equal([1, 2])
				}
			})

			it('set targets merge with the same semantics', async () => {
				const cud = MemStore.instance
				const rows = new Set<Row>([
					{ id: 1, name: 'a', gifts: 1 },
					{ id: 2, name: 'b', gifts: 2 },
				])
				const t = cud.from(rows)
				const out = await cud.executeReturning(t, {
					kind: 'mergeFrom',
					source: cud.from([
						{ id: 2, total: 22 },
						{ id: 3, total: 33 },
					]),
					match: (target, source) => target.id === source.id,
					whenMatched: (_target, source) => ({ gifts: source.total }),
					whenNotMatched: (source) => ({ id: source.id, name: 'n', gifts: source.total }),
				})
				expect(out).to.have.length(2)
				expect(out.map((r) => r.gifts)).to.deep.equal([22, 33])
				expect([...rows].map((r) => r.id)).to.deep.equal([1, 2, 3])
			})

			it('transactions: stage, commit, rollback, staged sources, self-source', async () => {
				const cud = MemStore.instance
				const rows: Row[] = [
					{ id: 1, name: 'a', gifts: 1 },
					{ id: 2, name: 'b', gifts: 2 },
				]
				const t = cud.from(rows)
				const trx = await cud.beginTransaction()
				await trx.execute(t, {
					kind: 'mergeFrom',
					source: cud.from([{ id: 1, total: 10 }]),
					match: (target, source) => target.id === source.id,
					whenMatched: () => ({ gifts: 100 }),
				})
				expect(rows.map((r) => r.gifts)).to.deep.equal([1, 2])
				expect(await trx.query(t).count()).to.equal(2)
				await trx.commit()
				expect(rows.map((r) => r.gifts)).to.deep.equal([100, 2])

				const trx2 = await cud.beginTransaction()
				await trx2.execute(t, {
					kind: 'mergeFrom',
					source: cud.from([{ id: 9, total: 9 }]),
					match: (target, source) => target.id === source.id,
					whenNotMatched: (source) => ({ id: source.id, name: 'n', gifts: source.total }),
				})
				expect(await trx2.query(t).count()).to.equal(3)
				await trx2.rollback()
				expect(rows.map((r) => r.id)).to.deep.equal([1, 2])

				const trx3 = await cud.beginTransaction()
				await trx3.execute(t, { kind: 'insert', rows: [{ id: 5, name: 'e', gifts: 5 }] })
				const n = await trx3.execute(t, {
					kind: 'mergeFrom',
					source: trx3.query(t).where((r) => r.id === 5),
					match: (target, source) => target.id === source.id,
					whenMatched: () => ({ gifts: 55 }),
				})
				expect(n).to.equal(1)
				await trx3.commit()
				expect(rows.find((r) => r.id === 5)!.gifts).to.equal(55)

				const rows4: Row[] = [{ id: 1, name: 'a', gifts: 1 }]
				const t4 = cud.from(rows4)
				const before = await cud.execute(t4, {
					kind: 'mergeFrom',
					source: t4.where((r) => r.id === 1),
					match: (target, source) => target.id === source.id,
					whenMatched: (_target, source) => ({ gifts: source.gifts + 10 }),
				})
				expect(before).to.equal(1)
				expect(rows4[0].gifts).to.equal(11)
			})
		})

		const rows2: Row[] = [
			{ id: 1, name: 'a', gifts: 1 },
			{ id: 1, name: 'a2', gifts: 2 },
		]
		const t2 = cud.from(rows2)
		try {
			await cud.execute(t2, {
				kind: 'mergeFrom',
				source: srcRows(cud, [{ id: 1, total: 5 }]),
				match: (target, source) => target.id === source.id,
				whenMatched: () => ({ gifts: 0 }),
			})
			expect.fail('expected duplicate-target rejection')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('multiple target rows')
		}
		expect(rows2.map((r) => r.gifts)).to.deep.equal([1, 2])
	})
})
