import { expect } from 'chai'
import { from } from '../src/index'
import {
	DbAtom,
	DbCollection,
	DbObject,
	DbOperator,
	DbVariable,
	parseObject,
	parsePredicate,
	parseScalarLambda,
	withBindingsScope,
} from '../src/provide'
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

	it('rejects non-scalar non-collection values and non-object args', () => {
		expect(() => (from([{ a: 1 }]) as any).bind({ k: { x: 1 } })).to.throw(/scalar/)
		expect(() => (from([{ a: 1 }]) as any).bind({ k: new Date() })).to.throw(/scalar|Date/)
		expect(() => (from([{ a: 1 }]) as any).bind([1, 2] as any)).to.throw(/plain object/)
	})

	it('accepts scalar arrays and Sets without changing scalar behavior', () => {
		expect(() => (from([{ a: 1 }]) as any).bind({ k: [1, 2, null] })).not.to.throw()
		expect(() => (from([{ a: 1 }]) as any).bind({ k: [] })).not.to.throw()
		expect(() => (from([{ a: 1 }]) as any).bind({ k: new Set(['a', 'b']) })).not.to.throw()
		expect(() => (from([{ a: 1 }]) as any).bind({ k: new Set<number>() })).not.to.throw()
	})

	it('rejects invalid collection elements', () => {
		const q = () => from([{ a: 1 }]) as any
		expect(() => q().bind({ k: [1, '1'] })).to.throw(/one scalar type|mixed/)
		expect(() => q().bind({ k: [undefined] })).to.throw(/undefined/)
		expect(() => q().bind({ k: [NaN] })).to.throw(/finite|NaN|non-finite/)
		expect(() => q().bind({ k: [Infinity] })).to.throw(/finite|non-finite/)
		expect(() => q().bind({ k: [[1]] })).to.throw(/finite|array/)
		expect(() => q().bind({ k: [{ x: 1 }] })).to.throw(/finite|object/)
		expect(() => q().bind({ k: new Set([1, 'a' as any]) })).to.throw(/one scalar type|mixed/)
		expect(() => q().bind({ k: new Set([{ x: 1 } as any]) })).to.throw(/finite|object/)
	})

	it('rejects sparse arrays (holes)', () => {
		// biome-ignore lint/suspicious/noSparseArray: the hole is the test input.
		expect(() => (from([{ a: 1 }]) as any).bind({ k: [, 1] })).to.throw(/hole|dense/)
	})

	it('rejects invalid bind keys for collections too', () => {
		expect(() => (from([{ a: 1 }]) as any).bind({ '0bad': [1] })).to.throw(/identifier/)
		expect(() => (from([{ a: 1 }]) as any).bind({ __outer: [1] })).to.throw(/reserved '__'/)
	})

	it('collection snapshot isolates later mutation (mem + sync)', async () => {
		// The lambda source must reference the bind key (`ids`): freezeLambda
		// rebinds exactly those names to the detached snapshot at composition.
		const ids: (number | null)[] = [1, 2]
		const w = from([{ v: 1 }, { v: 2 }, { v: 3 }]).bind({ ids })
		ids.push(3)
		// Frozen native lambda sees the detached snapshot [1,2] (native includes works).
		expect(await w.where((e) => ids.includes(e.v)).toArray()).to.deep.equal([{ v: 1 }, { v: 2 }])

		const idsSet: Set<number> = new Set([1])
		const s = from([{ v: 1 }, { v: 2 }]).bind({ idsSet })
		idsSet.add(2)
		expect(await s.where((e) => idsSet.has(e.v)).toArray()).to.deep.equal([{ v: 1 }])

		// Sync flavor: same detached semantics.
		const syncIds: number[] = [1]
		const ws = syncFrom([{ v: 1 }, { v: 2 }]).bind({ syncIds })
		syncIds.push(2)
		expect(ws.where((e) => syncIds.includes(e.v)).toArray()).to.deep.equal([{ v: 1 }])
	})

	it('descendant rebinding keeps its own snapshot', async () => {
		const ids = [1]
		const base = from([{ v: 1 }, { v: 2 }, { v: 3 }]).bind({ ids })
		const q1 = base.where((e) => ids.includes(e.v))
		const q2 = base.bind({ ids: [2, 3] }).where((e) => ids.includes(e.v))
		expect(await q1.toArray()).to.deep.equal([{ v: 1 }])
		expect(await q2.toArray()).to.deep.equal([{ v: 2 }, { v: 3 }])
		expect(await base.where((e) => ids.includes(e.v)).toArray()).to.deep.equal([{ v: 1 }])
	})

	it('isolates callback mutations across rows, executions, and descendants', async () => {
		const ids = [1]
		const seen = new Set([1])
		const source = [{ v: 1 }, { v: 2 }]
		const mutate = (e: { v: number }) => {
			const hit = ids.includes(e.v) && seen.has(e.v)
			ids.push(2)
			seen.add(2)
			return hit
		}
		const base = from(source).bind({ ids, seen })
		const q = base.where(mutate)
		expect(await q.toArray()).to.deep.equal([{ v: 1 }])
		expect(await q.toArray()).to.deep.equal([{ v: 1 }])
		expect(await base.where((e) => ids.includes(e.v)).toArray()).to.deep.equal([{ v: 1 }])
		const sync = syncFrom(source).bind({ ids, seen }).where(mutate)
		expect(sync.toArray()).to.deep.equal([{ v: 1 }])
		expect(sync.toArray()).to.deep.equal([{ v: 1 }])
		expect(ids).to.deep.equal([1])
		expect([...seen]).to.deep.equal([1])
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

describe('explicit-bind: collection IR and scope (2.1)', () => {
	it('bound arrays/sets scope to DbCollection preserving receiver', () => {
		const scope = withBindingsScope({}, { ids: [1, 2], tags: new Set(['a']) })
		expect(scope.ids).to.be.instanceOf(DbCollection)
		expect((scope.ids as DbCollection).receiver).to.equal('array')
		expect((scope.ids as DbCollection).snapshot()).to.deep.equal([1, 2])
		expect(scope.tags).to.be.instanceOf(DbCollection)
		expect((scope.tags as DbCollection).receiver).to.equal('set')
		// Scalar bindings stay DbAtom (no widening).
		expect(withBindingsScope({}, { k: 5 }).k).to.be.instanceOf(DbAtom)
	})

	it('bound-array includes normalizes to boolean includes IR', () => {
		const ids = [1, 2]
		const ir = parsePredicate((u: { id: number }) => ids.includes(u.id), {
			ids,
		}) as DbOperator<string>
		expect(ir).to.be.instanceOf(DbOperator)
		expect(ir.operator).to.equal('includes')
		expect(ir.operands[0]).to.be.instanceOf(DbCollection)
		expect((ir.operands[0] as DbCollection).receiver).to.equal('array')
		expect((ir.operands[0] as DbCollection).snapshot()).to.deep.equal([1, 2])
		expect(ir.operands[1]).to.be.instanceOf(DbVariable)
		expect(ir.type.kind).to.equal('boolean')
	})

	it('bound-Set has normalizes to boolean includes IR', () => {
		const ids = new Set([1])
		const ir = parsePredicate((u: { id: number }) => ids.has(u.id), { ids }) as DbOperator<string>
		expect(ir.operator).to.equal('includes')
		expect((ir.operands[0] as DbCollection).receiver).to.equal('set')
		expect((ir.operands[0] as DbCollection).snapshot()).to.deep.equal([1])
		expect(ir.type.kind).to.equal('boolean')
	})

	it('collection projections and scalar comparisons reject with collection diagnostics', () => {
		const ids = [1]
		expect(() => parseObject((_u: { id: number }) => ({ v: ids }), { ids })).to.throw(
			/Collection bindings.*membership receiver/
		)
		expect(() =>
			parsePredicate((u: { id: number }) => u.id === (ids as unknown as number), { ids })
		).to.throw(/Collection bindings.*membership receiver/)
		expect(() =>
			parseScalarLambda((_u: { id: number }) => ids as unknown as number, { ids })
		).to.throw(/Collection bindings.*membership receiver/)
		expect(() =>
			parsePredicate((u: { name: string }) => u.name.startsWith(ids as unknown as string), { ids })
		).to.throw(/Collection bindings.*membership receiver/)
		expect(() =>
			parsePredicate((_u: { id: number }) => ids.includes(ids as unknown as number), { ids })
		).to.throw(/Collection bindings.*membership receiver/)
	})

	it('DbCollection is not a DbAtom scalar and carries null type', () => {
		const c = new DbCollection('array', [1])
		expect(c).to.not.be.instanceOf(DbAtom)
		expect(c).to.not.be.instanceOf(DbObject)
		expect(c.type.kind).to.equal('null')
		expect(c.snapshot()).to.deep.equal([1])
		c.snapshot().push(2 as never)
		expect(c.snapshot()).to.deep.equal([1])
	})

	it('rejects unsupported membership forms without inferring from names', () => {
		const ids = [1, 2]
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const evilSrc = '(u) => ids.includes(u.id)'
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const evil = new Function(`return (${evilSrc})`)() as (u: { id: number }) => boolean
		expect(() => parsePredicate(evil)).to.throw(/free identifier 'ids'/)
		// Bound array with Set method.
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const badMethodSrc = '(u) => ids.has(u.id)'
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const badMethod = new Function(`return (${badMethodSrc})`)() as (u: { id: number }) => boolean
		expect(() => parsePredicate(badMethod, { ids })).to.throw(/use 'includes\(value\)'/)
		// Bound Set with array method.
		const sids = new Set([1])
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const badSetSrc = '(u) => sids.includes(u.id)'
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const badSetMethod = new Function(`return (${badSetSrc})`)() as (u: { id: number }) => boolean
		expect(() => parsePredicate(badSetMethod, { sids })).to.throw(/use 'has\(value\)'/)
		// Arity violations.
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const zeroSrc = '(u) => ids.includes()'
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const zero = new Function(`return (${zeroSrc})`)() as (u: { id: number }) => boolean
		expect(() => parsePredicate(zero, { ids })).to.throw(/exactly one argument/)
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const twoSrc = '(u) => ids.includes(u.id, 1)'
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const two = new Function(`return (${twoSrc})`)() as (u: { id: number }) => boolean
		expect(() => parsePredicate(two, { ids })).to.throw(/exactly one argument/)
		// String receiver keeps string predicate (not membership).
		const ir = parsePredicate(
			(u: { name: string }) => u.name.includes('Al'),
			{}
		) as DbOperator<string>
		expect(ir.operator).to.equal('includes')
		expect(ir.operands[0]).to.be.instanceOf(DbVariable)
		// Terminal row contains stays a row probe (not membership): no crash at parse.
		expect(() => parsePredicate((u: { id: number }) => u.id > 0, {})).not.to.throw()
	})

	it('lambda params shadow collection bindings', () => {
		const ids = [1, 2]
		const ir = parsePredicate((ids: { id: number }) => ids.id > 1, { ids }) as DbOperator<string>
		expect(ir.operator).to.equal('>')
		expect(ir.operands[0]).to.be.instanceOf(DbVariable)
	})

	it('unbound collection names keep the bind hint', () => {
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const fnSrc = '(u) => ids.includes(u.id)'
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const fn = new Function(`return (${fnSrc})`)() as (u: { id: number }) => boolean
		expect(() => parsePredicate(fn)).to.throw(/free identifier 'ids'.*\.bind\(\{ ids \}\)/)
	})
})

describe('explicit-bind: collection coverage (2.4)', () => {
	const rows = [
		{ id: 1, name: 'a' },
		{ id: 2, name: 'b' },
		{ id: 3, name: 'c' },
		{ id: null as number | null, name: 'n' },
	]

	it('predicate membership: arrays, Sets, duplicates, empty, null-only', async () => {
		const ids: (number | null)[] = [1, 1, 2]
		const seen: Set<string> = new Set(['a', 'b'])
		const empty: (number | null)[] = [] as number[]
		const nulls: (number | null)[] = [null]
		const base = from(rows).bind({
			ids,
			seen,
			empty,
			nulls,
		})
		// Duplicates do not duplicate result rows.
		expect(await base.where((u) => ids.includes(u.id)).toArray()).to.deep.equal([
			{ id: 1, name: 'a' },
			{ id: 2, name: 'b' },
		])
		expect(await base.where((u) => seen.has(u.name)).toArray()).to.have.length(2)
		expect(await base.where((u) => empty.includes(u.id)).toArray()).to.deep.equal([])
		expect(await base.where((u) => nulls.includes(u.id)).toArray()).to.deep.equal([
			{ id: null, name: 'n' },
		])
	})

	it('projection membership: boolean flags with null rows', async () => {
		const ids: (number | null)[] = [1, null]
		const q = from(rows).bind({ ids })
		const flags = await q.select((u) => ({ id: u.id, hit: ids.includes(u.id) })).toArray()
		expect(flags).to.deep.equal([
			{ id: 1, hit: true },
			{ id: 2, hit: false },
			{ id: 3, hit: false },
			{ id: null, hit: true },
		])
		expect(flags.every((f) => typeof f.hit === 'boolean')).to.equal(true)
	})

	it('negation complements membership including null rows', async () => {
		const ids: (number | null)[] = [1, null]
		const q = from(rows).bind({ ids })
		const neg = await q
			.where((u) => !ids.includes(u.id))
			.select((u) => u.id)
			.toArray()
		expect(neg).to.deep.equal([2, 3])
		const pos = new Set(
			await q
				.where((u) => ids.includes(u.id))
				.select((u) => u.id)
				.toArray()
		)
		expect(new Set([...pos, ...neg])).to.deep.equal(new Set([1, 2, 3, null]))
	})

	it('invalid forms reject at composition', () => {
		const ids = [1]
		// Row-dependent collection elements cannot become a SQL value list.
		expect(() => parsePredicate((u: { id: number }) => [u.id].includes(u.id), {})).to.throw(
			/scalar constants/
		)
		// Collection in scalar projection rejects.
		expect(() => parseObject((_u: { id: number }) => ({ v: ids }), { ids })).to.throw(
			/Collection bindings/
		)
	})

	it('mutation between executions keeps the frozen snapshot', async () => {
		const ids: (number | null)[] = [1]
		const q = from(rows).bind({ ids })
		expect(await q.where((u) => ids.includes(u.id)).toArray()).to.have.length(1)
		ids.push(2, 3)
		// The composed binding still observes [1] only.
		expect(await q.where((u) => ids.includes(u.id)).toArray()).to.have.length(1)
	})
})

describe('inline collection membership', () => {
	it('normalizes literals to the same membership IR without a binding scope', () => {
		const ir = parsePredicate((u: { id: number }) =>
			[-1, 2, null].includes(u.id)
		) as DbOperator<string>
		expect(ir.operator).to.equal('includes')
		expect(ir.operands[0]).to.be.instanceOf(DbCollection)
		expect((ir.operands[0] as DbCollection).snapshot()).to.deep.equal([-1, 2, null])
	})

	it('evaluates inline membership on memory and sync roots', async () => {
		const rows = [{ id: 1 }, { id: 2 }, { id: null }]
		const predicate = (u: { id: number | null }) => ![1, null].includes(u.id)
		expect(await from(rows).where(predicate).toArray()).to.deep.equal([{ id: 2 }])
		expect(syncFrom(rows).where(predicate).toArray()).to.deep.equal([{ id: 2 }])
	})

	it('rejects invalid literals and array values outside membership receivers', () => {
		for (const source of [
			'(u) => [1, "x"].includes(u.id)',
			'(u) => [, 1].includes(u.id)',
			'(u) => [undefined].includes(u.id)',
			'(u) => [[1]].includes(u.id)',
			'(u) => [...[1]].includes(u.id)',
			'(u) => [1].includes(u.id, 0)',
			'(u) => [1].has(u.id)',
			'(u) => [1]',
		]) {
			const fn = new Function(`return (${source})`)() as (u: { id: number }) => boolean
			expect(() => parsePredicate(fn), source).to.throw()
		}
	})
})
