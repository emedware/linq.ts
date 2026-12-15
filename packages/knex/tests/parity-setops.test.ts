import { DirectQueryable, from as fromArray } from '@linq.ts/core'
import { expect } from 'chai'
import { arrayStaff, arrayUsers, sortRows } from './parity-fixture'
import { clearQueries, executedQueries, provider, type SalaryUser, type User } from './provider'
import '@linq.ts/core/mem-set'
import '@linq.ts/core/mem-sequence'
import '@linq.ts/core/mem-order'

describe('query-language-parity: set operations', () => {
	beforeEach(() => {
		clearQueries()
	})
	it('union dedups with UNION in one statement', async () => {
		void provider
		const local = await fromArray(arrayUsers)
			.select((u) => ({ department: u.department }))
			.union(fromArray(arrayUsers).select((u) => ({ department: u.department })))
			.toArray()
		expect(sortRows(local.map((r) => r.department))).to.deep.equal(['HR', 'IT'])
		const rows = await (
			provider
				.from<User>('users')
				.select((u) => ({ department: u.department }))
				.union(
					provider.from<User>('users').select((u) => ({ department: u.department }))
				) as unknown as { toArray(): Promise<{ department: string }[]> }
		).toArray()
		expect(sortRows(rows.map((r) => r.department))).to.deep.equal(['HR', 'IT'])
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql.toLowerCase()).to.contain('union')
	})
	it('unionBy dedups by key with UNION ALL + window in one statement', async () => {
		const rows = await (
			provider
				.from<User>('users')
				.select((u) => ({ name: u.name, department: u.department }))
				.unionBy(
					provider.from<User>('users').select((u) => ({ name: u.name, department: u.department })),
					(u) => u.department
				) as unknown as { toArray(): Promise<{ name: string; department: string }[]> }
		).toArray()
		expect(sortRows(rows.map((r) => r.department))).to.deep.equal(
			['HR', 'HR', 'IT', 'IT']
				.sort()
				.filter((v, i, a) => a.indexOf(v) === i)
				.sort()
		)
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql.toLowerCase()).to.contain('union all')
		expect(executedQueries[0].sql.toLowerCase()).to.contain('row_number')
	})
	it('intersectBy/exceptBy lower to IN / NOT IN probes in one statement each', async () => {
		const inter = await (
			provider.from<User>('users').intersectBy(
				provider.from<User>('users').where((u) => u.department === 'HR'),
				(u) => u.department
			) as unknown as { toArray(): Promise<User[]> }
		).toArray()
		expect(inter.map((r) => r.name).sort()).to.deep.equal(['Alice', 'Charlie'])
		expect(executedQueries[executedQueries.length - 1].sql.toLowerCase()).to.contain(' in ')
		const ex = await (
			provider.from<User>('users').exceptBy(
				provider.from<User>('users').where((u) => u.department === 'HR'),
				(u) => u.department
			) as unknown as { toArray(): Promise<User[]> }
		).toArray()
		expect(ex.map((r) => r.name).sort()).to.deep.equal(['Bob', 'David'])
		expect(executedQueries[executedQueries.length - 1].sql.toLowerCase()).to.contain('not in')
	})
	it('distinctBy keeps the first row per key via ROW_NUMBER in one statement', async () => {
		const rows = await (
			provider.from<SalaryUser>('staff').distinctBy((u) => u.department) as unknown as {
				toArray(): Promise<SalaryUser[]>
			}
		).toArray()
		expect(rows.map((r) => r.name).sort()).to.deep.equal(['Alice', 'Bob'])
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql.toLowerCase()).to.contain('row_number')
		const local = await fromArray(arrayStaff)
			.distinctBy((u) => u.department)
			.toArray()
		expect(sortRows(rows.map((r) => r.name))).to.deep.equal(sortRows(local.map((r) => r.name)))
	})
	it('except/intersect parity with emitted SQL', async () => {
		const users = provider.from<User>('users')
		const hr = provider
			.from<User>('users')
			.where((u) => u.department === 'HR')
			.select((u) => ({ name: u.name }))
		const all = users.select((u) => ({ name: u.name }))
		const ex = await (
			all.except(hr) as unknown as { toArray(): Promise<{ name: string }[]> }
		).toArray()
		expect(ex.map((r) => r.name).sort()).to.deep.equal(['Bob', 'David'])
		expect(executedQueries[executedQueries.length - 1].sql.toLowerCase()).to.contain('except')
		const inter = await (
			all.intersect(hr) as unknown as { toArray(): Promise<{ name: string }[]> }
		).toArray()
		expect(inter.map((r) => r.name).sort()).to.deep.equal(['Alice', 'Charlie'])
	})
	it('shared sequence ops reject explicitly (not absent) on the SQL surface', async () => {
		// Shared sequence surface: Knex has no native translation for
		// skipWhile/takeWhile/skipLast/takeLast/chunk/zip/append/prepend, so
		// each is a callable rejection naming operator+provider — thrown at
		// invocation, before any statement executes (spy below).
		// selectMany likewise throws on Knex: no nested table per row.
		const q = provider.from<User>('users') as unknown as Record<string, (...a: never[]) => unknown>
		for (const op of [
			'skipWhile',
			'takeWhile',
			'skipLast',
			'takeLast',
			'chunk',
			'zip',
			'append',
			'prepend',
		]) {
			expect(q[op], op).to.be.a('function')
			expect(() => q[op](...([] as never[])), op).to.throw(`${op}() is not supported on Knex`)
		}
		expect(executedQueries, 'no implicit fetch').to.have.length(0)
		expect(q.selectMany, 'selectMany').to.be.a('function')
		expect(() =>
			(q.selectMany as (s: (u: User) => User[]) => unknown).call(q, (u) => [u])
		).to.throw(/selectMany\(\) is not supported on Knex/)
		// `reverse` stays supported with ordering: flips the ORDER BY chain
		// in one statement; unordered reversal keeps its diagnostic.
		expect(typeof q.reverse).to.equal('function')
		const local = new DirectQueryable(arrayUsers, [])
			.orderBy((u) => u.age)
			.skipWhile((u) => u.age < 30)
			.toArray()
		expect(local.map((r) => r.name)).to.deep.equal(['Bob', 'Charlie'])
	})
	it('sequence ops chain after explicit client-row evaluation', async () => {
		const client = provider
			.from<User>('users')
			.union([{ id: 9, name: 'Zed', age: 99, department: 'HR' }])
		const promise = client.append({ id: 10, name: 'Ann', age: 20, department: 'IT' }).toArray()
		expect(promise).to.be.instanceOf(Promise)
		const rows = await promise
		expect(rows.map((r) => r.name)).to.include('Zed')
		expect(rows.map((r) => r.name)).to.include('Ann')
		const window = await client
			.orderBy((u) => u.age)
			.skipWhile((u) => u.age < 30)
			.toArray()
		expect(window.map((r) => r.name)).to.not.include('Alice')
	})
})
