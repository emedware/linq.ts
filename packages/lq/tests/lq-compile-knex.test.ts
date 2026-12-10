import { from as memFrom } from '@linq.ts/core'
import { expect } from 'chai'
import type { Department, User } from '../../knex/tests/provider'
import { clearQueries, executedQueries, provider } from '../../knex/tests/provider'
import * as lqEmitRead from '../src/emit-read'
import lq from '../src/index'
import '@linq.ts/core/mem-join'
import { compileSource } from '../src/plugin'

// File samples embed raw lq`...` templates without nesting template literals (BT === '`').
const BT = '/*`*/'.slice(2, 3)

function lqFile(body: string): string {
	return `const q = lq${BT}${body}${BT}`
}

describe('lq-compile knex parity (emitted calls run on Knex)', () => {
	beforeEach(() => {
		clearQueries()
	})
	it('compiled join returns runtime-identical rows on Knex', async () => {
		const users = provider.from<User>('users')
		const departments = provider.from<Department>('departments')
		const body =
			'from u in ${users} join d in ${departments} on u.department equals d.name select { user: u.name, dept: d.name }'
		const [compiled] = compileSource(lqFile(body), 'f.ts')
		expect(compiled, 'should compile').to.not.equal(undefined)
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const fn = new Function(
			'__emit',
			'users',
			'departments',
			`return (${compiled.code}).toArray()`
		) as (...args: unknown[]) => Promise<unknown[]>
		const emitted = await fn({ ...lqEmitRead, from: memFrom }, users, departments)
		const expected = await lq<{
			user: string
			dept: string
		}>`from u in ${users} join d in ${departments} on u.department equals d.name select { user: u.name, dept: d.name }`.toArray()
		expect([...emitted].sort()).to.deep.equal([...expected].sort())
		expect(emitted.length).to.be.greaterThan(0)
	})

	it('compiled join after identity select into returns runtime-identical rows on Knex', async () => {
		const users = provider.from<User>('users')
		const departments = provider.from<Department>('departments')
		const body =
			'from u in ${users} select u into a join d in ${departments} on a.department equals d.name select { user: a.name, dept: d.name }'
		const [compiled] = compileSource(lqFile(body), 'f.ts')
		expect(compiled, 'should compile').to.not.equal(undefined)
		// Identity `select u into a` emits no `.select()` (scope rename).
		expect(compiled.code).to.not.contain('.select(')
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const fn = new Function(
			'__emit',
			'users',
			'departments',
			`return (${compiled.code}).toArray()`
		) as (...args: unknown[]) => Promise<unknown[]>
		const emitted = await fn({ ...lqEmitRead, from: memFrom }, users, departments)
		const expected = await lq<{
			user: string
			dept: string
		}>`from u in ${users} select u into a join d in ${departments} on a.department equals d.name select { user: a.name, dept: d.name }`.toArray()
		expect([...emitted].sort()).to.deep.equal([...expected].sort())
		expect(emitted.length).to.be.greaterThan(0)
		// The emitted join is one statement: filter to its shape — the
		// identity path emits no `.select()`, so no derived table.
		const emittedSql = executedQueries.at(-1)?.sql ?? ''
		expect(emittedSql.toLowerCase()).to.contain('join')
		expect(emittedSql).to.not.contain('__sqo')
	})

	it('compiled join after computed select into wraps a single derived-table statement on Knex', async () => {
		const users = provider.from<User>('users')
		const departments = provider.from<Department>('departments')
		const body =
			'from u in ${users} select { deptId: u.department } into a join d in ${departments} on a.deptId equals d.name select { user: a.deptId, dept: d.name }'
		const [compiled] = compileSource(lqFile(body), 'f.ts')
		expect(compiled, 'should compile').to.not.equal(undefined)
		expect(compiled.code).to.contain('.select((u) => ({ deptId: u.department }))')
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const fn = new Function(
			'__emit',
			'users',
			'departments',
			`return (${compiled.code}).toArray()`
		) as (...args: unknown[]) => Promise<unknown[]>
		const emitted = await fn({ ...lqEmitRead, from: memFrom }, users, departments)
		const expected = await lq<{
			user: string
			dept: string
		}>`from u in ${users} select { deptId: u.department } into a join d in ${departments} on a.deptId equals d.name select { user: a.deptId, dept: d.name }`.toArray()
		const sort = (rows: unknown[]) =>
			[...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
		expect(sort(emitted)).to.deep.equal(sort(expected))
		expect(emitted.length).to.be.greaterThan(0)
		// The emitted join is one statement with the projected outer wrapped
		// as a derived table: `from (select ...) as __sqo0`.
		const emittedSql = executedQueries.at(-1)?.sql ?? ''
		expect(emittedSql.toLowerCase()).to.contain('join')
		expect(emittedSql).to.contain('__sqo0')
	})

	it('compiled scalar join after select into preserves the Knex scalar-projection limit', async () => {
		// Scalar `select u.department into a` projects `department as value`;
		// the scalar key (`on a equals ...`) addresses a column the Knex
		// provider cannot resolve. Compilation succeeds (language-valid) and
		// execution preserves the provider's explicit failure — same as the
		// sibling scalar-continuation limit (`where` after scalar `into` needs
		// the filter first). No materialization is injected.
		const users = provider.from<User>('users')
		const departments = provider.from<Department>('departments')
		const body =
			'from u in ${users} select u.department into a join d in ${departments} on a equals d.name select { user: a, dept: d.name }'
		const [compiled] = compileSource(lqFile(body), 'f.ts')
		expect(compiled, 'should compile').to.not.equal(undefined)
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const fn = new Function(
			'__emit',
			'users',
			'departments',
			`return (${compiled.code}).toArray()`
		) as (...args: unknown[]) => Promise<unknown[]>
		let emittedErr: unknown = null
		try {
			await fn({ ...lqEmitRead, from: memFrom }, users, departments)
		} catch (e) {
			emittedErr = e
		}
		let runtimeErr: unknown = null
		try {
			await lq`from u in ${users} select u.department into a join d in ${departments} on a equals d.name select { user: a, dept: d.name }`.toArray()
		} catch (e) {
			runtimeErr = e
		}
		expect((runtimeErr as Error)?.message ?? 'runtime: no error').to.match(/no such column|value/i)
		expect((emittedErr as Error)?.message ?? 'emitted: no error').to.equal(
			(runtimeErr as Error)?.message
		)
	})

	it('compiled member-from preserves the explicit Knex provider failure', async () => {
		// Compilation succeeds (language-valid); execution rejects with the
		// provider's explicit selectMany diagnostic — no silent fallback, no
		// client-side materialization.
		const users = provider.from<User>('users')
		const body = 'from u in ${users} from o in u.orders select o.total'
		const [compiled] = compileSource(lqFile(body), 'f.ts')
		expect(compiled, 'should compile').to.not.equal(undefined)
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const fn = new Function('__emit', 'users', `return (${compiled.code}).toArray()`) as (
			...args: unknown[]
		) => Promise<unknown[]>
		let err: unknown = null
		try {
			await fn({ ...lqEmitRead, from: memFrom }, users)
		} catch (e) {
			err = e
		}
		expect((err as Error)?.message ?? 'no error').to.match(/selectMany.*not supported on Knex/)
	})

	it('compiled receiver shorthand returns runtime-identical rows on Knex', async () => {
		const users = provider.from<User>('users')
		const body = 'from u in ${users} where u.age > 25 select u.{ name, dept: u.department }'
		const [compiled] = compileSource(lqFile(body), 'f.ts')
		expect(compiled, 'should compile').to.not.equal(undefined)
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const fn = new Function('__emit', 'users', `return (${compiled.code}).toArray()`) as (
			...args: unknown[]
		) => Promise<unknown[]>
		const emitted = await fn({ ...lqEmitRead, from: memFrom }, users)
		const expected = await lq<{
			name: string
			dept: string
		}>`from u in ${users} where u.age > 25 select { name: u.name, dept: u.department }`.toArray()
		expect([...emitted].sort()).to.deep.equal([...expected].sort())
		expect(emitted.length).to.be.greaterThan(0)
	})
})
