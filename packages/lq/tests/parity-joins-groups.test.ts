import { mem } from '@linq.ts/core'
import '@linq.ts/core/mem-aggregate'
import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-join'
import '@linq.ts/core/mem-order'
import { expect } from 'chai'
import type { Knex } from 'knex'
import type { KnexStore } from '../../knex/src/index'
import type { PDept, PUser } from './parity-helpers'
import {
	compileParityCell,
	lq,
	makeParitySqlite,
	parityUsers,
	runCompiledParity,
	sortParityRows,
} from './parity-helpers'

type Mode = 'fluent' | 'runtime' | 'compiled'
type Provider = 'memory' | 'sqlite'

let sqliteStore: KnexStore
let sqliteDb: Knex
let sqliteUsers: unknown
let sqliteDepts: unknown
let sqliteQueries: { sql: string; bindings: unknown[] }[] = []

beforeEach(async () => {
	const made = await makeParitySqlite()
	sqliteDb = made.db
	sqliteStore = made.store
	sqliteUsers = sqliteStore.from('p_users')
	sqliteDepts = sqliteStore.from('p_depts')
	sqliteQueries = []
	sqliteDb.on('query', (event: { sql: string; bindings: unknown[] }) => {
		sqliteQueries.push({ sql: event.sql, bindings: [...event.bindings] })
	})
})

afterEach(async () => {
	await sqliteDb.destroy()
})

function rootsFor(p: Provider): { users: unknown; depts: unknown } {
	if (p === 'memory')
		return {
			users: mem.from(parityUsers()),
			depts: [
				{ id: 1, name: 'HR' },
				{ id: 2, name: 'IT' },
				{ id: 3, name: 'Empty' },
			],
		}
	return { users: sqliteUsers, depts: sqliteDepts }
}

describe('parity reads S4-S5 (select-into join, group aggregate filter)', () => {
	it('S4 select-into join executes fixed rows with one SQL statement', async () => {
		const expected = sortParityRows([
			{ user: 'Alice', dept: 'HR' },
			{ user: 'Bob', dept: 'IT' },
			{ user: "O'Brien; DROP TABLE users;--", dept: 'IT' },
		])
		for (const provider of ['memory', 'sqlite'] as Provider[]) {
			for (const mode of ['fluent', 'runtime', 'compiled'] as Mode[]) {
				const label = 'S4 select-into join'
				let rows: unknown[]
				if (mode === 'fluent') {
					rows = await (async () => {
						const { users, depts } = rootsFor(provider)
						try {
							return await (
								users as {
									select<T>(s: (u: PUser) => T): {
										join<I, K, R>(
											inner: unknown,
											ok: (o: T) => K,
											ik: (i: I) => K,
											r: (o: T, i: I) => R
										): { toArray(): Promise<R[]> }
									}
								}
							)
								.select((u) => ({ name: u.name, dept: u.department }))
								.join<PDept, string, { user: string; dept: string }>(
									depts,
									(a) => a.dept,
									(d) => d.name,
									(a, d) => ({ user: a.name, dept: (d as PDept).name })
								)
								.toArray()
						} catch (e) {
							throw new Error(
								`parity cell [${provider}/${mode}] ${label} failed: ${(e as Error).message}`
							)
						}
					})()
				} else if (mode === 'runtime') {
					const { users, depts } = rootsFor(provider)
					sqliteQueries.length = 0
					const q = lq<{
						user: string
						dept: string
					}>`from u in ${users} select { name: u.name, dept: u.department } into a join d in ${depts} on a.dept equals d.name select { user: a.name, dept: d.name }`
					if (provider === 'sqlite') {
						expect(
							sqliteQueries,
							`cell [${provider}/${mode}] construction runs no SQL`
						).to.have.length(0)
					}
					try {
						rows = await q.toArray()
					} catch (e) {
						throw new Error(
							`parity cell [${provider}/${mode}] ${label} failed: ${(e as Error).message}`
						)
					}
				} else {
					const code = compileParityCell(
						'from u in ${users} select { name: u.name, dept: u.department } into a join d in ${depts} on a.dept equals d.name select { user: a.name, dept: d.name }'
					)
					const { users, depts } = rootsFor(provider)
					sqliteQueries.length = 0
					try {
						rows = await runCompiledParity(code, { users, depts })
					} catch (e) {
						throw new Error(
							`parity cell [${provider}/${mode}] ${label} failed: ${(e as Error).message}`
						)
					}
				}
				expect(sortParityRows(rows), `cell [${provider}/${mode}] ${label}`).to.deep.equal(expected)
				if (provider === 'sqlite') {
					expect(sqliteQueries.length, `cell [${provider}/${mode}] one statement`).to.equal(1)
					expect(sqliteQueries[0].sql.toLowerCase()).to.contain('join')
				}
			}
		}
	})

	it('S5 group-into aggregate filter matches fixed report with one SQL statement', async () => {
		const expected = sortParityRows([
			{ dept: 'HR', n: 1 },
			{ dept: 'IT', n: 2 },
		])
		for (const provider of ['memory', 'sqlite'] as Provider[]) {
			for (const mode of ['fluent', 'runtime', 'compiled'] as Mode[]) {
				const label = 'S5 group aggregate filter'
				let rows: unknown[]
				if (mode === 'fluent') {
					const { users } = rootsFor(provider)
					try {
						rows = await (
							users as {
								groupBy<K, R>(
									ks: (u: PUser) => K,
									r: (k: K, g: { count(): number }) => R
								): { where(p: (r: R) => boolean): { toArray(): Promise<R[]> } }
							}
						)
							.groupBy(
								(u) => u.department,
								(k, g) => ({ dept: k as string, n: g.count() })
							)
							.where((r) => (r as { dept: string }).dept !== 'Finance')
							.toArray()
					} catch (e) {
						throw new Error(
							`parity cell [${provider}/${mode}] ${label} failed: ${(e as Error).message}`
						)
					}
				} else if (mode === 'runtime') {
					const { users } = rootsFor(provider)
					sqliteQueries.length = 0
					const q = lq<{
						dept: string
						n: number
					}>`from u in ${users} group u by u.department into g where g.key != 'Finance' select { dept: g.key, n: g.count() }`
					if (provider === 'sqlite') {
						expect(
							sqliteQueries,
							`cell [${provider}/${mode}] inspection runs no SQL`
						).to.have.length(0)
					}
					try {
						rows = await q.toArray()
					} catch (e) {
						throw new Error(
							`parity cell [${provider}/${mode}] ${label} failed: ${(e as Error).message}`
						)
					}
				} else {
					const code = compileParityCell(
						"from u in ${users} group u by u.department into g where g.key != 'Finance' select { dept: g.key, n: g.count() }"
					)
					const { users } = rootsFor(provider)
					sqliteQueries.length = 0
					try {
						rows = await runCompiledParity(code, { users })
					} catch (e) {
						throw new Error(
							`parity cell [${provider}/${mode}] ${label} failed: ${(e as Error).message}`
						)
					}
				}
				expect(sortParityRows(rows), `cell [${provider}/${mode}] ${label}`).to.deep.equal(expected)
				if (provider === 'sqlite') {
					expect(sqliteQueries.length, `cell [${provider}/${mode}] one statement`).to.equal(1)
				}
			}
		}
	})
})
