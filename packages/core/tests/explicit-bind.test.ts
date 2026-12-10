import { expect } from 'chai'
import { from, parsePredicate } from '../src/provide'
import { from as syncFrom } from '../src/sync'
import '@linq.ts/core/mem-order'

describe('explicit-bind: mem/sync snapshot semantics (2.2)', () => {
	const rows = [{ stuff: 1 }, { stuff: 5 }, { stuff: 10 }]

	it('freezes at bind: mutate-after-where keeps the bound value (mem)', async () => {
		let k = 5
		const w = from(rows)
			.bind({ k })
			.where((e) => e.stuff > k)
		k = 1
		expect(await w.toArray()).to.deep.equal([{ stuff: 10 }])
	})

	it('freezes at bind: mutate-after-where keeps the bound value (sync)', () => {
		let k = 5
		const w = syncFrom(rows)
			.bind({ k })
			.where((e) => e.stuff > k)
		k = 1
		expect(w.toArray()).to.deep.equal([{ stuff: 10 }])
	})

	it('freezes select/orderBy/count selectors at composition', async () => {
		let m = 10
		const s = from(rows)
			.bind({ m })
			.select((e) => e.stuff + m)
		m = 0
		expect(await s.toArray()).to.deep.equal([11, 15, 20])
		let c = 5
		const p = from(rows)
			.bind({ c })
			.count((e) => e.stuff > c)
		c = 100
		expect(await p).to.equal(1)
	})

	it('mem parity with knex lowering: bound identifier is a literal', () => {
		const k = 5
		const ir: any = parsePredicate((e: { stuff: number }) => e.stuff > k, { k })
		expect(ir.operands[1].value).to.equal(5)
	})
})

describe('explicit-bind: core state and parser scope (1.1/1.2)', () => {
	it('rejects bad keys (non-identifier, reserved __ prefix except __vN)', () => {
		expect(() => (from([{ a: 1 }]) as any).bind({ '0bad': 1 })).to.throw(/identifier/)
		expect(() => (from([{ a: 1 }]) as any).bind({ __outer: 1 })).to.throw(/reserved '__'/)
		expect(() => (from([{ a: 1 }]) as any).bind({ __v0: 1 })).not.to.throw()
	})

	it('rejects non-scalar values and non-object args', () => {
		expect(() => (from([{ a: 1 }]) as any).bind({ k: { x: 1 } })).to.throw(/scalar/)
		expect(() => (from([{ a: 1 }]) as any).bind({ k: [1] })).to.throw(/scalar/)
		expect(() => (from([{ a: 1 }]) as any).bind([1, 2] as any)).to.throw(/plain object/)
	})

	it('bound identifier lowers to DbAtom(5); unbound still throws with the bind hint', () => {
		const k = 5
		const ir: any = parsePredicate((u: { age: number }) => u.age > k, { k })
		expect(ir.operands[1].constructor.name).to.equal('DbAtom')
		expect(ir.operands[1].value).to.equal(5)
		// Build the free-identifier lambda dynamically: a static `evil`
		// reference would not typecheck, but the parser sees the same source.
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const evilFn = new Function('u', 'u.age > evil;') as (u: { age: number }) => boolean
		expect(() => parsePredicate(evilFn)).to.throw(/free identifier 'evil'.*\.bind\(\{ evil \}\)/)
	})

	it('lambda params shadow bind keys', () => {
		const ir: any = parsePredicate((k: { a: number }) => k.a > 1, { k: 999 })
		expect(ir.operands[0].name).to.equal('a')
	})

	it('last-wins merge on re-bind', async () => {
		const rows = [{ stuff: 1 }, { stuff: 5 }, { stuff: 10 }]
		const k = 5
		const q = from(rows).bind({ k }).bind({ k: 9 })
		expect(await q.where((e) => e.stuff > k).toArray()).to.deep.equal([{ stuff: 10 }])
	})
})
