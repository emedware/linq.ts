import { from as memFrom } from '@linq.ts/core'
import { expect } from 'chai'
import type { Department, User } from '../../knex/tests/provider'
import { clearQueries, provider } from '../../knex/tests/provider'
import * as lqEmitRead from '../src/emit-read'
import lq from '../src/index'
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

	it('compiled group-aggregate returns runtime-identical rows on Knex', async () => {
		const users = provider.from<User & { salary: number }>('users')
		const body =
			'from u in ${users} group u by u.department into g select { dept: g.key, n: g.count() }'
		const [compiled] = compileSource(lqFile(body), 'f.ts')
		expect(compiled, 'should compile').to.not.equal(undefined)
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const fn = new Function('__emit', 'users', `return (${compiled.code}).toArray()`) as (
			...args: unknown[]
		) => Promise<unknown[]>
		const emitted = await fn({ ...lqEmitRead, from: memFrom }, users)
		const expected = await lq<{
			dept: string
			n: number
		}>`from u in ${users} group u by u.department into g select { dept: g.key, n: g.count() }`.toArray()
		const sort = (rows: unknown[]) =>
			[...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
		expect(sort(emitted)).to.deep.equal(sort(expected))
		expect(emitted.length).to.be.greaterThan(0)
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
