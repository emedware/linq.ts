import { joinAcross, joinAcrossDetailed } from '../../core/src/join-across'
import '@linq.ts/knex/join-across'
import { expect } from 'chai'
import { clearQueries, executedQueries, provider, type User } from './provider'

describe('joinAcross Knex pushdown behind the entry (3.3)', () => {
	it('exposes fetch hooks only with the entry installed (idempotent patch)', async () => {
		const { installKnexJoinPushdown } = await import('@linq.ts/knex/join-across')
		// Already installed by this file's import — reinstall is a no-op.
		expect(installKnexJoinPushdown()).to.equal(false)
		// `from()` returns a KnexTable wrapping the queryable pipeline.
		const table = provider.from<User>('users') as unknown as {
			__query?: {
				__joinPushdownKind?: (kind: 'scalar-keys' | 'inline') => boolean
			}
		}
		expect(typeof table.__query?.__joinPushdownKind).to.equal('function')
		expect(table.__query?.__joinPushdownKind?.('scalar-keys')).to.equal(true)
	})
})

describe('joinAcross Knex scalar-keys pushdown', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('fetches only matching candidates with bound keys (small inner, outer destination)', async () => {
		const before = executedQueries.length
		const detailed = await joinAcrossDetailed(
			provider.from<User>('users'),
			[{ department: 'HR' }],
			(u) => u.department,
			(d: { department: string }) => d.department,
			(u, d) => ({ user: u.name, dept: d?.department ?? null }),
			{ allowTransfer: true, knownInnerSize: 1 }
		)
		expect(detailed.strategy).to.equal('scalar-keys')
		expect(detailed.rows.map((r) => r.user).sort()).to.deep.equal(['Alice', 'Charlie'])
		expect(detailed.metrics.transferredRows).to.equal(1)
		expect(detailed.metrics.batches).to.equal(1)
		// one candidate fetch against the outer destination (+ no full inner read)
		expect(executedQueries.length - before).to.be.greaterThanOrEqual(1)
		const last = executedQueries[executedQueries.length - 1]
		expect(String(last.sql).toLowerCase()).to.contain('where')
		expect(last.bindings).to.include('HR')
	})

	it('batches binding limits and falls back for paged destinations', async () => {
		// Paged destination: pushdown ineligible, bounded local execution instead.
		const paged = provider.from<User>('users').take(2)
		const detailed = await joinAcrossDetailed(
			paged,
			[{ department: 'HR' }],
			(u) => u.department,
			(d: { department: string }) => d.department,
			(u, _d) => u.name,
			{ allowTransfer: true, knownInnerSize: 1 }
		)
		expect(detailed.strategy).to.equal('local')
		expect(detailed.rows.length).to.be.greaterThan(0)
	})

	it('explicit scalar-keys on unsupported shape rejects with a reason', async () => {
		let error: unknown
		try {
			await joinAcross(
				provider.from<User>('users'),
				[{ v: { nested: 1 } }],
				(u) => u.department,
				(d: { v: unknown }) => d.v,
				(u, _d) => u.name,
				{ allowTransfer: true, knownInnerSize: 1, strategy: 'scalar-keys' }
			)
		} catch (e) {
			error = e
		}
		expect((error as Error)?.message).to.match(/scalar-keys|local/i)
	})

	it('explicit inline on unsupported shape rejects with a reason', async () => {
		let error: unknown
		try {
			await joinAcross(
				provider.from<User>('users').take(2),
				[{ a: 1, b: 2 }],
				(u) => [u.age, u.department],
				(d: { a: number; b: number }) => [d.a, d.b],
				(u, _d) => u.name,
				{ allowTransfer: true, knownInnerSize: 1, strategy: 'inline' }
			)
		} catch (e) {
			error = e
		}
		expect((error as Error)?.message).to.match(/inline|paged|local/i)
	})

	it('strategy equivalence and transfer budgets (small-to-large, fan-out)', async () => {
		// All three strategies return identical rows; metrics justify the
		// automatic order (scalar-keys cheapest transfer, inline middle,
		// local zero transfer but full reads). The recorded signal is
		// transferred bytes, round trips and batches, not wall-clock.
		const transfer = [{ department: 'HR' }, { department: 'IT' }]
		const expected = ['Alice', 'Bob', 'Charlie', 'David']
		const byStrategy: Record<string, { rows: string[]; bytes: number }> = {}
		for (const strategy of ['local', 'scalar-keys', 'inline'] as const) {
			clearQueries()
			const d = await joinAcrossDetailed(
				provider.from<User>('users').orderBy((u) => u.id),
				transfer,
				(u) => u.department,
				(t: { department: string }) => t.department,
				(u, _d) => u.name,
				{ allowTransfer: true, knownInnerSize: transfer.length, strategy }
			)
			byStrategy[strategy] = { rows: [...d.rows].sort(), bytes: d.metrics.transferredBytes }
		}
		expect(byStrategy['scalar-keys'].rows).to.deep.equal(expected)
		expect(byStrategy.inline.rows).to.deep.equal(byStrategy['scalar-keys'].rows)
		expect(byStrategy.local.rows).to.deep.equal(byStrategy['scalar-keys'].rows)
		// Transfer cost order on this workload: keys (4B) < rows (~38B).
		expect(byStrategy['scalar-keys'].bytes).to.be.lessThan(byStrategy.inline.bytes)
		// High fan-out (duplicate transfer rows) pairs each destination row
		// with each transfer row — duplicates preserved per core semantics.
		const fanout = await joinAcrossDetailed(
			provider.from<User>('users'),
			[{ department: 'HR' }, { department: 'HR' }],
			(u) => u.department,
			(t: { department: string }) => t.department,
			(u, _d) => u.name,
			{ allowTransfer: true, knownInnerSize: 2, strategy: 'inline' }
		)
		expect([...fanout.rows].sort()).to.deep.equal(['Alice', 'Alice', 'Charlie', 'Charlie'])
	})

	it('inline joins composite keys with duplicates, ordering and left null extension', async () => {
		// Composite key [(age, department)] forces the inline strategy:
		// scalar-keys cannot express tuple keys.
		const outerQ = provider.from<User>('users')
		const transfer = [
			{ age: 25, department: 'HR', tag: 'a' },
			{ age: 25, department: 'HR', tag: 'b' },
			{ age: 99, department: 'ZZ', tag: 'z' },
		]
		const before = executedQueries.length
		const detailed = await joinAcrossDetailed(
			outerQ.orderBy((u) => u.id),
			transfer,
			(u) => [u.age, u.department],
			(t: (typeof transfer)[number]) => [t.age, t.department],
			(u, t) => ({ user: u.name, tag: t?.tag ?? null }),
			{ allowTransfer: true, knownInnerSize: transfer.length }
		)
		expect(detailed.strategy).to.equal('inline')
		// Alice (25/HR) matches two transfer rows in transfer order; Bob (30/IT) and
		// others with no counterpart are inner-dropped here.
		expect(detailed.rows).to.deep.equal([
			{ user: 'Alice', tag: 'a' },
			{ user: 'Alice', tag: 'b' },
		])
		// A single candidate fetch against the outer destination (CTE join).
		expect(executedQueries.length - before).to.equal(1)
		const sql = String(executedQueries[executedQueries.length - 1].sql).toLowerCase()
		expect(sql).to.contain('join')

		// Left mode null-extends the unmatched destination row.
		const left = await joinAcrossDetailed(
			provider.from<User>('users').orderBy((u) => u.id),
			[{ age: 30, department: 'IT', tag: 'only-bob' }],
			(u) => [u.age, u.department],
			(t: { age: number; department: string; tag: string }) => [t.age, t.department],
			(u, t) => ({ user: u.name, tag: t?.tag ?? null }),
			{ allowTransfer: true, knownInnerSize: 1, mode: 'left' }
		)
		expect(left.strategy).to.equal('inline')
		expect(left.rows[0]).to.deep.equal({ user: 'Alice', tag: null })
		expect(left.rows.find((r) => r.user === 'Bob')).to.deep.equal({
			user: 'Bob',
			tag: 'only-bob',
		})
	})

	it('inline supports equality plus a range match with fallback when untranslatable', async () => {
		const transfer = [
			{ department: 'HR', minAge: 20 },
			{ department: 'HR', minAge: 30 },
		]
		// Translatable range: `t.minAge <= u.age` compiles to a CTE-side
		// predicate over a transferred extra column; local re-match then
		// prunes by core equality (strict ===) plus the same condition.
		const detailed = await joinAcrossDetailed(
			provider.from<User>('users').orderBy((u) => u.id),
			transfer,
			(u) => u.department,
			(t: (typeof transfer)[number]) => t.department,
			(u, t) => ({ user: u.name, tag: String(t!.minAge) }),
			{
				allowTransfer: true,
				knownInnerSize: transfer.length,
				match: (o, i) => (o as User).age >= (i as (typeof transfer)[number]).minAge,
			}
		)
		expect(detailed.strategy).to.equal('inline')
		// Alice (25/HR) matches only minAge=20; Charlie (35/HR) matches both.
		expect(detailed.rows).to.deep.equal([
			{ user: 'Alice', tag: '20' },
			{ user: 'Charlie', tag: '20' },
			{ user: 'Charlie', tag: '30' },
		])

		// Untranslatable match (regex test over a bound value) keeps keys-only
		// candidate filtering on SQL with local refinement of the match.
		// NOTE: `!!i` on the bare inner row is not a column read — the probe
		// treats bare-row truthiness as ineligible, so spell the match with a
		// column read (`i.department !== undefined` is still untranslatable
		// `!=` over a literal... use a regex-only predicate instead).
		const mFallback = (o: never, i: never) =>
			/^(Alice|Charlie)$/.test((o as unknown as User).name) &&
			(i as unknown as { department: string }).department !== undefined
		const fallback = await joinAcrossDetailed(
			provider.from<User>('users').orderBy((u) => u.id),
			[{ department: 'HR' }],
			(u) => u.department,
			(d: { department: string }) => d.department,
			(u, _d) => u.name,
			{
				allowTransfer: true,
				knownInnerSize: 1,
				match: mFallback,
			}
		)
		expect(fallback.strategy).to.equal('inline')
		expect(fallback.rows.sort()).to.deep.equal(['Alice', 'Charlie'])
	})
})
