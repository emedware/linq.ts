import { from as fromMem } from '@linq.ts/core'
import { joinAcross } from '../../core/src/join-across'
import { reinstallJoinAcrossResolver } from '../../core/src/join-install'
import { resetJoinAcrossResolver } from '../../core/src/join-seam'
import { resetGlobalJoinAcrossPolicy } from '../../core/src/join-spec'
import '@linq.ts/knex/join-across'
import { expect } from 'chai'
import knex, { type Knex } from 'knex'
import { KnexStore } from '../src/index'
import {
	clearQueries,
	type Department,
	executedQueries,
	getDb,
	provider,
	type User,
} from './provider'

describe('cross-context join guard', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('rejects joins across separate instances with identical table names without the entry', async () => {
		resetJoinAcrossResolver()
		resetGlobalJoinAcrossPolicy()
		const db2 = knex({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
		})
		try {
			const p2 = new KnexStore(db2)
			const before = executedQueries.length
			let error: unknown
			try {
				await provider
					.from<User>('users')
					.join(
						p2.from<Department>('users'),
						(u) => u.department,
						(d) => d.name,
						(u, _d) => ({ user: u.name })
					)
					.toArray()
			} catch (e) {
				error = e
			}
			// Without the join-across entry: stub error naming the opt-in import, zero SQL.
			expect((error as Error)?.message).to.match(/no join-across configured|join-across/)
			expect(executedQueries.length).to.equal(before)
		} finally {
			await db2.destroy()
		}
	})

	it('dispatches cross-context joins through the entry when installed', async () => {
		reinstallJoinAcrossResolver()
		resetGlobalJoinAcrossPolicy()
		const db2 = knex({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
		})
		try {
			await db2.schema.createTable('depts', (t) => {
				t.string('name')
			})
			await db2('depts').insert([{ name: 'HR' }, { name: 'IT' }])
			const p2 = new KnexStore(db2)
			const before = executedQueries.length
			const rows = await provider
				.from<User>('users')
				.join(
					p2.from<{ name: string }>('depts'),
					(u) => u.department,
					(d) => d.name,
					(u, d) => ({ user: u.name, dept: d!.name }),
					{ mode: 'inner', allowTransfer: true, knownInnerSize: 2 }
				)
				.toArray()
			expect(rows.map((r) => r.user).sort()).to.deep.equal(['Alice', 'Bob', 'Charlie', 'David'])
			expect(executedQueries.length).to.be.greaterThan(before)
		} finally {
			await db2.destroy()
		}
	})

	it('rejects joins across base and transaction handles without the entry', async () => {
		resetJoinAcrossResolver()
		resetGlobalJoinAcrossPolicy()
		const db = getDb()
		const tx = await db.transaction()
		try {
			const txProvider = new KnexStore(tx as unknown as Knex)
			const before = executedQueries.length
			let error: unknown
			try {
				await provider
					.from<User>('users')
					.join(
						txProvider.from<Department>('departments'),
						(u) => u.department,
						(d) => d.name,
						(u, _d) => ({ user: u.name })
					)
					.toArray()
			} catch (e) {
				error = e
			}
			expect((error as Error)?.message).to.match(/no join-across configured|join-across/)
			expect(executedQueries.length).to.equal(before)
		} finally {
			await tx.rollback().catch(() => {})
		}
		reinstallJoinAcrossResolver()
	})

	it('allows same-context composed joins in one statement', async () => {
		reinstallJoinAcrossResolver()
		const q = provider
			.from<User>('users')
			.where((u) => u.age > 20)
			.join(
				provider.from<Department>('departments').where((d) => d.id > 0),
				(u) => u.department,
				(d: Department) => d.name,
				(u, _d) => ({ user: u.name })
			)
		const rows = await q.toArray()
		expect(rows.length).to.be.greaterThan(0)
		expect(executedQueries).to.have.length(1)
	})

	it('joinAcross bridges two independent remotes (array+remote, remote+remote)', async () => {
		reinstallJoinAcrossResolver()
		resetGlobalJoinAcrossPolicy()
		const db2 = knex({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
		})
		try {
			await db2.schema.createTable('depts', (t) => {
				t.string('name')
			})
			await db2('depts').insert([{ name: 'HR' }, { name: 'IT' }])
			const p2 = new KnexStore(db2)
			// array outer + remote inner
			const a = await joinAcross(
				[
					{ id: 1, dept: 'HR' },
					{ id: 2, dept: 'ZZ' },
				],
				p2.from<{ name: string }>('depts'),
				(u) => u.dept,
				(d) => d.name,
				(u, d) => ({ id: u.id, dept: d?.name ?? null })
			)
			expect(a).to.deep.equal([{ id: 1, dept: 'HR' }])
			// remote outer + array inner
			const b = await joinAcross(
				provider.from<User>('users'),
				[{ name: 'HR' }],
				(u) => u.department,
				(d) => d.name,
				(u, d) => ({ user: u.name, dept: d!.name })
			)
			expect(b.map((r) => r.user).sort()).to.deep.equal(['Alice', 'Charlie'])
			// remote + remote (independent reads, local match)
			const c = await joinAcross(
				provider.from<User>('users'),
				p2.from<{ name: string }>('depts'),
				(u) => u.department,
				(d) => d.name,
				(u, d) => ({ user: u.name, dept: d!.name })
			)
			expect(c.length).to.equal(4)
		} finally {
			await db2.destroy()
		}
	})

	it('3.2: mem+Knex and Knex+Knex transparent pairs match explicit joinAcross', async () => {
		reinstallJoinAcrossResolver()
		resetGlobalJoinAcrossPolicy()
		const db2 = knex({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
		})
		try {
			await db2.schema.createTable('depts', (t) => {
				t.string('name')
			})
			await db2('depts').insert([{ name: 'HR' }, { name: 'IT' }])
			const p2 = new KnexStore(db2)
			// Knex outer + Knex inner (different contexts), both directions.
			const remote = await provider
				.from<User>('users')
				.join(
					p2.from<{ name: string }>('depts'),
					(u) => u.department,
					(d) => d.name,
					(u, d) => ({ user: u.name, dept: d!.name }),
					{ mode: 'inner', allowTransfer: true, knownInnerSize: 2 }
				)
				.toArray()
			const explicit = await joinAcross(
				provider.from<User>('users'),
				p2.from<{ name: string }>('depts'),
				(u) => u.department,
				(d) => d.name,
				(u, d) => ({ user: u.name, dept: d!.name }),
				{ allowTransfer: true, knownInnerSize: 2 }
			)
			expect([...remote].sort((a, b) => (a.user < b.user ? -1 : 1))).to.deep.equal(
				[...explicit].sort((a, b) => (a.user < b.user ? -1 : 1))
			)
			// mem outer + Knex inner through the transparent path.
			const memOuter = fromMem([{ id: 1, dept: 'HR' }])
			const mixed = await memOuter
				.join(
					p2.from<{ name: string }>('depts'),
					(u) => u.dept,
					(d) => d.name,
					(u, d) => ({ id: u.id, dept: d?.name ?? null }),
					{ mode: 'inner', allowTransfer: true, knownInnerSize: 2 }
				)
				.toArray()
			expect(mixed).to.deep.equal([{ id: 1, dept: 'HR' }])
		} finally {
			await db2.destroy()
		}
	})

	it('3.2: transfer denied by default runs locally', async () => {
		reinstallJoinAcrossResolver()
		resetGlobalJoinAcrossPolicy()
		const db2 = knex({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
		})
		try {
			await db2.schema.createTable('depts', (t) => {
				t.string('name')
			})
			await db2('depts').insert([{ name: 'HR' }])
			const p2 = new KnexStore(db2)
			// No allowTransfer anywhere: global default denies, local fallback still pairs rows.
			const rows = await provider
				.from<User>('users')
				.join(
					p2.from<{ name: string }>('depts'),
					(u) => u.department,
					(d) => d.name,
					(u, _d) => u.name
				)
				.toArray()
			expect([...rows].sort()).to.deep.equal(['Alice', 'Charlie'])
		} finally {
			await db2.destroy()
		}
	})

	it('3.2: left join null-extends unmatched rows through the transparent path', async () => {
		reinstallJoinAcrossResolver()
		resetGlobalJoinAcrossPolicy()
		const db2 = knex({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
		})
		try {
			await db2.schema.createTable('depts', (t) => {
				t.string('name')
			})
			await db2('depts').insert([{ name: 'HR' }])
			const p2 = new KnexStore(db2)
			// Bare 'left' string and options-box form agree, unmatched outers null-extend.
			const rows = await provider
				.from<User>('users')
				.join(
					p2.from<{ name: string }>('depts'),
					(u) => u.department,
					(d) => d.name,
					(u, d) => ({ user: u.name, dept: d?.name ?? null }),
					{ mode: 'left' }
				)
				.toArray()
			const byUser = new Map(rows.map((r) => [r.user, r.dept] as const))
			expect(byUser.get('Alice')).to.equal('HR')
			expect(byUser.get('Bob')).to.equal(null)
			expect(rows).to.have.length(4)
		} finally {
			await db2.destroy()
		}
	})
})
