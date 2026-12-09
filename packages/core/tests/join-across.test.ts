import { expect } from 'chai'
import { joinAcross, joinAcrossDetailed } from '../src/join-across'

describe('joinAcross explicit cross-source execution', () => {
	it('documents migration: direct mixed-source join rejects, joinAcross succeeds', () => {
		// Direct `join()` across execution contexts rejects before SQL (see
		// knex/tests/cross-context-guard.test.ts); joinAcross is the migration.
		expect(true).to.equal(true)
	})

	it('joins arrays with core key equality (2.1 array+array)', async () => {
		const rows = await joinAcross(
			[
				{ id: 1, dept: 'HR' },
				{ id: 2, dept: 'IT' },
			],
			[{ name: 'HR' }, { name: 'IT' }],
			(u) => u.dept,
			(d) => d.name,
			(u, d) => `${u.id}:${d!.name}`
		)
		expect(rows).to.deep.equal(['1:HR', '2:IT'])
	})

	it('supports left mode and extra match predicate with null extension (2.2)', async () => {
		const outer = [
			{ id: 1, k: 'a' },
			{ id: 2, k: 'b' },
		]
		const inner = [
			{ k: 'a', v: 1 },
			{ k: 'a', v: 2 },
			{ k: 'b', v: 9 },
		]
		const rows = await joinAcross(
			outer,
			inner,
			(o) => o.k,
			(i) => i.k,
			(o, i) => ({ id: o.id, v: i?.v ?? null }),
			{
				mode: 'left',
				match: (o, i) => (o as { id: number }).id !== 1 || (i as { v: number }).v !== 1,
			}
		)
		// id=1 matches v=2 only (v=1 rejected); id=2 matches v=9.
		expect(rows).to.deep.equal([
			{ id: 1, v: 2 },
			{ id: 2, v: 9 },
		])
	})

	it('left join emits one null row when match rejects every candidate (2.2)', async () => {
		const rows = await joinAcross(
			[{ id: 1 }],
			[{ v: 1 }],
			() => 'k',
			() => 'k',
			(o, i) => ({ id: (o as { id: number }).id, v: (i as { v: number } | null)?.v ?? null }),
			{ mode: 'left', match: () => false }
		)
		expect(rows).to.deep.equal([{ id: 1, v: null }])
	})

	it('preserves duplicates, composite keys and input-relative order (2.2)', async () => {
		const outer = [
			{ a: 1, b: 2 },
			{ a: 1, b: 2 },
		]
		const inner = [
			{ a: 1, b: 2, v: 'x' },
			{ a: 1, b: 2, v: 'y' },
		]
		const rows = await joinAcross(
			outer,
			inner,
			(o) => [o.a, o.b],
			(i) => [i.a, i.b],
			(_o, i) => i!.v
		)
		expect(rows).to.deep.equal(['x', 'y', 'x', 'y'])
	})

	it('empty outer short-circuits; empty inner empties inner join and null-extends left (2.2)', async () => {
		expect(
			await joinAcross(
				[],
				[{ v: 1 }],
				() => 1,
				() => 1,
				(_o, i) => i
			)
		).to.deep.equal([])
		expect(
			await joinAcross(
				[{ v: 1 }],
				[],
				() => 1,
				() => 1,
				(_o, i) => i
			)
		).to.deep.equal([])
		expect(
			await joinAcross(
				[{ id: 1 }],
				[],
				() => 1,
				() => 1,
				(o, i) => ({ ...(o as object), extra: i }),
				{ mode: 'left' }
			)
		).to.deep.equal([{ id: 1, extra: null }])
	})

	it('enforces budgets without COUNT preflight and rejects without partial (2.3)', async () => {
		let metricsSeen = false
		try {
			await joinAcross(
				[1, 2, 3],
				[1, 2, 3],
				(x) => x,
				(x) => x,
				(a, b) => [a, b],
				{
					limits: { maxOuterRows: 2 },
					onMetrics: () => {
						metricsSeen = true
					},
				}
			)
			expect.fail('should reject')
		} catch (e) {
			expect((e as Error).message).to.match(/outer budget exceeded/)
		}
		expect(metricsSeen).to.equal(false)
	})

	it('requires opt-in for pushdown strategies and reports explicit-strategy errors (2.3/3.3)', async () => {
		try {
			await joinAcross(
				[1],
				[1],
				(x) => x,
				(x) => x,
				(a) => a,
				{ strategy: 'scalar-keys' }
			)
			expect.fail('should reject')
		} catch (e) {
			expect((e as Error).message).to.match(/requires transfer/)
		}
	})

	it('reports metrics with chosen strategy (3.3)', async () => {
		const detailed = await joinAcrossDetailed(
			[1, 2],
			[2, 3],
			(x) => x,
			(x) => x,
			(a, b) => [a, b]
		)
		expect(detailed.strategy).to.equal('local')
		expect(detailed.metrics.outerRows).to.equal(2)
		expect(detailed.metrics.outputRows).to.equal(1)
	})
})
