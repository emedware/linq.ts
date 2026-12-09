import { joinAcross } from '@linq.ts/core/provide'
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

	it('rejects joins across separate instances with identical table names before SQL', async () => {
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
						(u, d) => ({ user: u.name })
					)
					.toArray()
			} catch (e) {
				error = e
			}
			expect((error as Error)?.message).to.match(/different execution contexts|joinAcross/)
			expect(executedQueries.length).to.equal(before)
		} finally {
			await db2.destroy()
		}
	})

	it('rejects joins across base and transaction handles before SQL', async () => {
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
						(u, d) => ({ user: u.name })
					)
					.toArray()
			} catch (e) {
				error = e
			}
			expect((error as Error)?.message).to.match(/different execution contexts|joinAcross/)
			expect(executedQueries.length).to.equal(before)
		} finally {
			await tx.rollback().catch(() => {})
		}
	})

	it('allows same-context composed joins in one statement', async () => {
		const q = provider
			.from<User>('users')
			.where((u) => u.age > 20)
			.join(
				provider.from<Department>('departments').where((d) => d.id > 0),
				(u) => u.department,
				(d: Department) => d.name,
				(u, d) => ({ user: u.name })
			)
		const rows = await q.toArray()
		expect(rows.length).to.be.greaterThan(0)
		expect(executedQueries).to.have.length(1)
	})

	it('joinAcross bridges two independent remotes (array+remote, remote+remote)', async () => {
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
})
