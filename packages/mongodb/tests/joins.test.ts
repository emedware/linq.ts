import { expect } from 'chai'
import { resetJoinAcrossResolver } from '../../core/src/join-seam'
import { resetGlobalJoinAcrossPolicy } from '../../core/src/join-spec'
import { FakeDb } from '../src/fake'
import { MongoProvider } from '../src/index'
import { SCHEMA, SEED } from './helpers'

function seeded(): { db: FakeDb; provider: MongoProvider } {
	const db = new FakeDb({
		users: SEED.map((r) => ({ ...r })),
		departments: [
			{ id: 10, name: 'HR' },
			{ id: 20, name: 'IT' },
		],
	})
	return { db, provider: new MongoProvider(db as never, { schemas: SCHEMA }) }
}
describe('mongodb: native equality joins', () => {
	beforeEach(() => {
		resetJoinAcrossResolver()
		resetGlobalJoinAcrossPolicy()
	})
	afterEach(() => {
		resetJoinAcrossResolver()
		resetGlobalJoinAcrossPolicy()
	})
	it('paged inner lookup applies the inner window before matching', async () => {
		const { provider } = seeded()
		// Inner window keeps only HR; outer IT rows find no match (inner join).
		const inner = provider
			.from<{ id: number; name: string }>('departments')
			.orderBy((d) => d.id)
			.take(1)
		const rows = await provider
			.from<{ id: number; name: string; dept: string }>('users')
			.join(
				inner,
				(u) => u.dept,
				(d) => d.name,
				(u, d) => ({ user: u.name, dept: d!.name })
			)
			.toArray()
		expect(rows.map((r) => r.user).sort()).to.deep.equal(['Alice', 'Charlie'])
	})
	it('left join null shaping follows the shared null projection contract', async () => {
		const { provider } = seeded()
		const rows = await provider
			.from<{ id: number; name: string; dept: string }>('users')
			.join(
				provider.from<{ id: number; name: string }>('departments'),
				(u) => u.dept,
				(d) => d.name,
				(u, d) => ({ user: u.name, dept: d?.name ?? null }),
				'left'
			)
			.toArray()
		expect(rows).to.have.length(4)
		expect(rows.every((r) => r.dept !== null)).to.equal(true)
	})
	it('inner join flattens matches: take(1) returns one joined row', async () => {
		const db = new FakeDb({
			users: [
				{ id: 1, name: 'Alice', age: 25, dept: 'HR' },
				{ id: 2, name: 'Bob', age: 30, dept: 'IT' },
			],
			depts: [
				{ name: 'HR', loc: 'A' },
				{ name: 'HR', loc: 'B' },
				{ name: 'IT', loc: 'C' },
			],
		})
		const provider = new MongoProvider(db as never, {
			schemas: {
				...SCHEMA,
				depts: { name: { kind: 'string' }, loc: { kind: 'string' } },
			},
		})
		const rows = await provider
			.from<{ name: string; dept: string }>('users')
			.join(
				provider.from<{ name: string; loc: string }>('depts'),
				(u) => u.dept,
				(d) => d.name,
				(u, d) => ({ user: u.name, loc: d!.loc })
			)
			.take(1)
			.toArray()
		expect(rows).to.have.length(1)
	})
	it('inner join count() counts joined rows, not outer documents', async () => {
		const db = new FakeDb({
			users: [
				{ id: 1, name: 'Alice', age: 25, dept: 'HR' },
				{ id: 2, name: 'Bob', age: 30, dept: 'IT' },
			],
			depts: [
				{ name: 'HR', loc: 'A' },
				{ name: 'HR', loc: 'B' },
				{ name: 'IT', loc: 'C' },
			],
		})
		const provider = new MongoProvider(db as never, {
			schemas: {
				...SCHEMA,
				depts: { name: { kind: 'string' }, loc: { kind: 'string' } },
			},
		})
		const n = await provider
			.from<{ name: string; dept: string }>('users')
			.join(
				provider.from<{ name: string; loc: string }>('depts'),
				(u) => u.dept,
				(d) => d.name,
				(u, d) => ({ user: u.name, loc: d!.loc })
			)
			.count()
		// HR matches twice, IT once.
		expect(n).to.equal(3)
	})
	it('cross-database joins retain the core opt-in boundary', async () => {
		const { provider } = seeded()
		const db2 = new FakeDb({ departments: [{ id: 10, name: 'HR' }] })
		const other = new MongoProvider(db2 as never, { schemas: SCHEMA })
		let err: Error | null = null
		try {
			await provider
				.from<{ dept: string }>('users')
				.join(
					other.from<{ name: string }>('departments'),
					(u) => u.dept,
					(d) => d.name,
					(u: unknown, d: unknown) => ({ u, d: d! })
				)
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/join-across|materialize/i)
	})
})
