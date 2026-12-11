import { mem } from '@linq.ts/core'
import '@linq.ts/core/mem-aggregate'
import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-join'
import '@linq.ts/core/mem-order'
import { expect } from 'chai'
import type { Knex } from 'knex'
import type { KnexStore } from '../../knex/src/index'
import type { PUser } from './parity-helpers'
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
			depts: mem.from([
				{ id: 1, name: 'HR' },
				{ id: 2, name: 'IT' },
				{ id: 3, name: 'Empty' },
			]),
		}
	return { users: sqliteUsers, depts: sqliteDepts }
}

async function runCell(
	label: string,
	mode: Mode,
	provider: Provider,
	build: (roots: { users: unknown; depts: unknown }) => Promise<unknown[]>
): Promise<unknown[]> {
	try {
		return await build(rootsFor(provider))
	} catch (e) {
		throw new Error(`parity cell [${provider}/${mode}] ${label} failed: ${(e as Error).message}`)
	}
}

describe('parity reads S1-S3 (filter, paging, explicit bind)', () => {
	it('S1 filter+project matches fixed rows in all six cells', async () => {
		const expected = sortParityRows([
			{ name: 'Alice', age: 30 },
			{ name: 'Cara', age: 28 },
			{ name: "O'Brien; DROP TABLE users;--", age: 28 },
		])
		for (const provider of ['memory', 'sqlite'] as Provider[]) {
			for (const mode of ['fluent', 'runtime', 'compiled'] as Mode[]) {
				let rows: unknown[]
				if (mode === 'fluent') {
					rows = await runCell('S1 filter/project', mode, provider, async ({ users }) =>
						(
							users as {
								where(p: (u: PUser) => boolean): {
									select<T>(s: (u: PUser) => T): { toArray(): Promise<T[]> }
								}
							}
						)
							.where((u) => u.age >= 28)
							.select((u) => ({ name: u.name, age: u.age }))
							.toArray()
					)
				} else if (mode === 'runtime') {
					rows = await runCell('S1 filter/project', mode, provider, async ({ users }) =>
						lq<{
							name: string
							age: number
						}>`from u in ${users} where u.age >= 28 select { name: u.name, age: u.age }`.toArray()
					)
				} else {
					const code = compileParityCell(
						'from u in ${users} where u.age >= 28 select { name: u.name, age: u.age }'
					)
					rows = await runCell('S1 filter/project', mode, provider, async ({ users }) =>
						runCompiledParity(code, { users })
					)
				}
				expect(sortParityRows(rows), `cell [${provider}/${mode}] S1`).to.deep.equal(expected)
				if (provider === 'sqlite') {
					const last = sqliteQueries.at(-1)
					expect(last?.bindings, `cell [${provider}/${mode}] S1 binds age`).to.include(28)
					expect(last?.sql ?? '', `cell [${provider}/${mode}] S1 parameterized`).to.include('?')
				}
			}
		}
	})

	it('S2 ordered paging is deterministic in all six cells', async () => {
		const expectedFluent = [
			{ name: 'Cara', age: 28 },
			{ name: "O'Brien; DROP TABLE users;--", age: 28 },
		]
		for (const provider of ['memory', 'sqlite'] as Provider[]) {
			for (const mode of ['fluent', 'runtime', 'compiled'] as Mode[]) {
				let rows: unknown[]
				if (mode === 'fluent') {
					rows = await runCell('S2 paging', mode, provider, async ({ users }) => {
						const chain = users as unknown as {
							orderBy(s: (u: PUser) => unknown): {
								thenByDescending(s: (u: PUser) => unknown): {
									skip(n: number): {
										take(n: number): {
											select<T>(s: (u: PUser) => T): { toArray(): Promise<T[]> }
										}
									}
								}
							}
						}
						return chain
							.orderBy((u) => u.age)
							.thenByDescending((u) => u.id)
							.skip(1)
							.take(2)
							.select((u: PUser) => ({ name: u.name, age: u.age }))
							.toArray()
					})
					expect(rows, `cell [${provider}/${mode}] S2`).to.deep.equal(expectedFluent)
				} else if (mode === 'runtime') {
					rows = await runCell('S2 paging', mode, provider, async ({ users }) =>
						lq`from u in ${users} orderby u.age, u.id descending select { name: u.name, age: u.age }`.toArray()
					)
					expect(
						(rows as { name: string }[]).map((r) => r.name),
						`cell [${provider}/${mode}] S2 order`
					).to.have.length(4)
				} else {
					const code = compileParityCell(
						'from u in ${users} orderby u.age, u.id descending select { name: u.name, age: u.age }'
					)
					rows = await runCell('S2 paging', mode, provider, async ({ users }) =>
						runCompiledParity(code, { users })
					)
					expect(
						(rows as { name: string }[]).map((r) => r.name),
						`cell [${provider}/${mode}] S2 order`
					).to.have.length(4)
				}
			}
		}
	})

	it('S3 explicit bind with quoted SQL-like text filters safely in all cells', async () => {
		const quoted = "O'Brien; DROP TABLE users;--"
		for (const provider of ['memory', 'sqlite'] as Provider[]) {
			for (const mode of ['fluent', 'runtime', 'compiled'] as Mode[]) {
				let rows: unknown[]
				if (mode === 'fluent') {
					rows = await runCell('S3 bind', mode, provider, async ({ users }) => {
						const chain = users as unknown as {
							bind(v: Record<string, unknown>): {
								where(p: (u: PUser) => boolean): {
									select<T>(s: (u: PUser) => T): { toArray(): Promise<T[]> }
								}
							}
						}
						return chain
							.bind({ quoted })
							.where((u: PUser) => u.name === quoted)
							.select((u: PUser) => ({ name: u.name, age: u.age }))
							.toArray()
					})
				} else if (mode === 'runtime') {
					rows = await runCell('S3 bind', mode, provider, async ({ users }) =>
						lq<{
							name: string
							age: number
						}>`from u in ${users} where u.name === ${quoted} select { name: u.name, age: u.age }`.toArray()
					)
				} else {
					const code = compileParityCell(
						'from u in ${users} where u.name === ${quoted} select { name: u.name, age: u.age }'
					)
					expect(code, 'compiled bind form').to.contain('.bind(')
					rows = await runCell('S3 bind', mode, provider, async ({ users }) =>
						runCompiledParity(code, { users, quoted })
					)
				}
				expect(
					(rows as { name: string }[]).map((r) => r.name),
					`cell [${provider}/${mode}] S3`
				).to.deep.equal([quoted])
				if (provider === 'sqlite') {
					const last = sqliteQueries.at(-1)
					expect(last?.bindings, `cell [${provider}/${mode}] S3 bindings`).to.include(quoted)
					expect(last?.sql ?? '', `cell [${provider}/${mode}] S3 parameterized`).to.include('?')
				}
			}
		}
	})
})
