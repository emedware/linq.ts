import { from as fromArray } from '@linq.ts/core'
import { expect } from 'chai'
import knex from 'knex'
import { KnexStore } from '../../knex/src/index'
import { arrayDepartments, arrayUsers } from '../../knex/tests/parity-fixture'
import type { Department, User } from '../../knex/tests/provider'
import { clearQueries, executedQueries, provider } from '../../knex/tests/provider'
import lq from '../src/index'
import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-join'

describe('lq knex parity', () => {
	beforeEach(() => {
		clearQueries()
	})
	it('from-where-select matches Array and binds params with ?', async () => {
		const users = provider.from<User>('users')
		const min = 25
		const remote = await lq<string>`from u in ${users} where u.age > ${min} select u.name`.toArray()
		const local =
			await lq<string>`from u in ${arrayUsers} where u.age > ${min} select u.name`.toArray()
		const expected = await fromArray(arrayUsers)
			.where((u) => u.age > min)
			.select((u) => u.name)
			.toArray()
		expect([...remote].sort()).to.deep.equal([...expected].sort())
		expect([...local].sort()).to.deep.equal([...expected].sort())
		expect(executedQueries[0].bindings).to.include(min)
		expect(executedQueries[0].sql).to.not.include(
			String(min - 1) === '' ? 'IMPOSSIBLE' : `'${min}'`
		)
	})
	it('inline membership translates to one parameterized IN query', async () => {
		const users = provider.from<User>('users')
		const remote =
			await lq<string>`from u in ${users} where [25, 30].includes(u.age) select u.name`.toArray()
		const expected = arrayUsers.filter((u) => [25, 30].includes(u.age)).map((u) => u.name)
		expect(remote.sort()).to.deep.equal(expected.sort())
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql).to.match(/IN \(\?, \?\)/i)
		expect(executedQueries[0].bindings).to.deep.equal([25, 30])
	})
	it('inner join matches Array pairs', async () => {
		const users = provider.from<User>('users')
		const departments = provider.from<Department>('departments')
		const remote = await lq<{
			user: string
			dept: string
		}>`from u in ${users} join d in ${departments} on u.department equals d.name select { user: u.name, dept: d.name }`.toArray()
		const local = await lq<{
			user: string
			dept: string
		}>`from u in ${arrayUsers} join d in ${arrayDepartments} on u.department equals d.name select { user: u.name, dept: d.name }`.toArray()
		expect([...remote].sort()).to.deep.equal([...local].sort())
	})
	it('grouped aggregates match Array', async () => {
		const users = provider.from<User>('users')
		const remote = await lq<{
			dept: string
			n: number
		}>`from u in ${users} group u by u.department into g select { dept: g.key, n: g.count() }`.toArray()
		const local = await lq<{
			dept: string
			n: number
		}>`from u in ${arrayUsers} group u by u.department into g select { dept: g.key, n: g.count() }`.toArray()
		const sort = (rows: unknown[]) =>
			[...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
		expect(sort(remote)).to.deep.equal(sort(local))
	})
	it('where after group into pushes the key filter down on both providers', async () => {
		const users = provider.from<User>('users')
		const remote = await lq<{
			dept: string
			n: number
		}>`from u in ${users} group u by u.department into g where g.key != 'Finance' select { dept: g.key, n: g.count() }`.toArray()
		const local = await lq<{
			dept: string
			n: number
		}>`from u in ${arrayUsers} group u by u.department into g where g.key != 'Finance' select { dept: g.key, n: g.count() }`.toArray()
		const sort = (rows: unknown[]) =>
			[...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
		expect(sort(remote)).to.deep.equal(sort(local))
	})
	it('scalar select-into continuations need the filter first on Knex', async () => {
		const users = provider.from<User>('users')
		let err: unknown = null
		try {
			await lq`from u in ${users} select u.age into a where a > 25 select a`.toArray()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/need the filter before the projection on Knex/)
	})
	it('receiver shorthand matches the expanded object on both providers', async () => {
		const users = provider.from<User>('users')
		const short = await lq<{
			name: string
			dept: string
		}>`from u in ${users} where u.age > 25 select u.{ name, dept: u.department }`.toArray()
		const expanded = await lq<{
			name: string
			dept: string
		}>`from u in ${users} where u.age > 25 select { name: u.name, dept: u.department }`.toArray()
		expect([...short].sort()).to.deep.equal([...expanded].sort())
		const local = await lq<{
			name: string
			dept: string
		}>`from u in ${arrayUsers} where u.age > 25 select u.{ name, dept: u.department }`.toArray()
		expect([...local].sort()).to.deep.equal([...expanded].sort())
	})
	it('receiver shorthand in a joined projection matches on both providers', async () => {
		const users = provider.from<User>('users')
		const departments = provider.from<Department>('departments')
		const remote = await lq<{
			user: string
			dept: string
		}>`from u in ${users} join d in ${departments} on u.department equals d.name select u.{ user: u.name, dept: d.name }`.toArray()
		const local = await lq<{
			user: string
			dept: string
		}>`from u in ${arrayUsers} join d in ${arrayDepartments} on u.department equals d.name select u.{ user: u.name, dept: d.name }`.toArray()
		expect([...remote].sort()).to.deep.equal([...local].sort())
	})
	it('receiver shorthand binds placeholders as parameters on Knex', async () => {
		const users = provider.from<User>('users')
		const min = 25
		const rows = await lq<{
			name: string
			senior: boolean
		}>`from u in ${users} where u.age > ${min} select u.{ name, senior: u.age > ${min} }`.toArray()
		expect(rows.length).to.be.greaterThan(0)
		expect(executedQueries[executedQueries.length - 1].bindings).to.include(min)
		expect(executedQueries[executedQueries.length - 1].sql).to.not.include(`'${min}'`)
	})

	describe('lq CUD knex/idb integration (4.5 scoped)', () => {
		it('knex sqlite: delete executes once and count/await share the result', async () => {
			const makeKnex = (knex.default ?? knex) as unknown as (cfg: unknown) => {
				schema: {
					createTable(
						name: string,
						fn: (t: {
							increments(n: string): void
							string(n: string): void
							integer(n: string): void
						}) => void
					): Promise<void>
				}
				destroy(): Promise<void>
			}
			const db = makeKnex({
				client: 'sqlite3',
				connection: { filename: ':memory:' },
				useNullAsDefault: true,
			})
			await db.schema.createTable('kids', (t) => {
				t.increments('id')
				t.string('name')
				t.integer('age')
			})
			const provider = new KnexStore(db as never)
			const dbq = provider
			const t = dbq.table<{ id: number; name: string; age: number }>('kids')
			await t.insert([
				{ id: 1, name: 'a', age: 1 },
				{ id: 2, name: 'b', age: 2 },
			])
			// NOTE: Knex function-match lowering rejects inline-placeheld
			// lambdas (placeholder-bound closures); partial-object matches work.
			const cmd = lq`delete u in ${t} where u.age > ${1}`
			expect(await cmd.count()).to.equal(1)
			expect(await cmd.count()).to.equal(1)
			await db.destroy()
		})
	})
})
