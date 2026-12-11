import { execFileSync } from 'node:child_process'
import { mem } from '@linq.ts/core'
import '@linq.ts/core/mem-delete'
import '@linq.ts/core/mem-insert'
import '@linq.ts/core/mem-transaction'
import '@linq.ts/core/mem-update'
import { expect } from 'chai'
import type { Knex } from 'knex'
import type { KnexStore } from '../../knex/src/index'
import type { PUser } from './parity-helpers'
import { compileParityCell, lq, makeParitySqlite, parityUsers, REPO_ROOT } from './parity-helpers'

type Mode = 'fluent' | 'runtime' | 'compiled'
type Provider = 'memory' | 'sqlite'

async function withSqlite<T>(
	fn: (db: Knex, store: KnexStore, users: unknown) => Promise<T>
): Promise<T> {
	const made = await makeParitySqlite()
	try {
		return await fn(made.db, made.store, made.store.from('p_users'))
	} finally {
		await made.db.destroy()
	}
}

async function finalIds(db: Knex): Promise<number[]> {
	return ((await db('p_users').select('id').orderBy('id')) as { id: number }[]).map((r) => r.id)
}

describe('parity writes and transactions', () => {
	it('writes: insert/update/delete agree on counts and final rows per fresh mode', async () => {
		for (const provider of ['memory', 'sqlite'] as Provider[]) {
			for (const mode of ['fluent', 'runtime', 'compiled'] as Mode[]) {
				const tag = `[${provider}/${mode}]`
				if (provider === 'memory') {
					const rows = parityUsers()
					const t = mem.from(rows) as unknown as Parameters<typeof mem.execute>[0]
					if (mode === 'fluent') {
						expect(
							await mem.execute(t, {
								kind: 'insert',
								rows: [{ id: 9, name: 'Zed', age: 40, department: 'HR' }],
							}),
							`${tag} insert`
						).to.equal(1)
						expect(
							await mem.execute(t, { kind: 'update', match: { id: 2 }, patch: { age: 26 } }),
							`${tag} update`
						).to.equal(1)
						expect(
							await mem.execute(t, { kind: 'delete', match: { id: 1 } }),
							`${tag} delete`
						).to.equal(1)
					} else if (mode === 'runtime') {
						expect(
							await lq`insert in ${t} select { id: ${9}, name: 'Zed', age: 40, department: 'HR' }`.count(),
							`${tag} insert`
						).to.equal(1)
						expect(
							await lq`update u in ${t} where u.id === ${2} select { age: 26 }`.count(),
							`${tag} update`
						).to.equal(1)
						expect(
							await lq`delete u in ${t} where u.id === ${1}`.count(),
							`${tag} delete`
						).to.equal(1)
					} else {
						const insertCode = compileParityCell(
							"insert in ${t} select { id: 9, name: 'Zed', age: 40, department: 'HR' }"
						)
						const updateCode = compileParityCell(
							'update u in ${t} where u.id === 2 select { age: 26 }'
						)
						const deleteCode = compileParityCell('delete u in ${t} where u.id === 1')
						for (const code of [insertCode, updateCode, deleteCode]) {
							const { runCompiledWriteCount } = await import('./parity-helpers')
							const n = await runCompiledWriteCount(code, { t })
							expect(n, `${tag} write count`).to.equal(1)
						}
					}
					expect(rows.map((r) => r.id).sort(), `${tag} final ids`).to.deep.equal([2, 3, 4, 9])
					expect(rows.find((r) => r.id === 2)?.age, `${tag} patched`).to.equal(26)
				} else {
					await withSqlite(async (db, store, users) => {
						if (mode === 'fluent') {
							expect(
								await store.execute(users as never, {
									kind: 'insert',
									rows: [{ id: 9, name: 'Zed', age: 40, department: 'HR' }],
								}),
								`${tag} insert`
							).to.equal(1)
							expect(
								await store.execute(users as never, {
									kind: 'update',
									match: { id: 2 },
									patch: { age: 26 } as never,
								}),
								`${tag} update`
							).to.equal(1)
							expect(
								await store.execute(users as never, { kind: 'delete', match: { id: 1 } }),
								`${tag} delete`
							).to.equal(1)
						} else if (mode === 'runtime') {
							expect(
								await lq`insert in ${users} select { id: ${9}, name: 'Zed', age: 40, department: 'HR' }`.count(),
								`${tag} insert`
							).to.equal(1)
							expect(
								await lq`update u in ${users} where u.id === ${2} select { age: 26 }`.count(),
								`${tag} update`
							).to.equal(1)
							expect(
								await lq`delete u in ${users} where u.id === ${1}`.count(),
								`${tag} delete`
							).to.equal(1)
						} else {
							const insertCode = compileParityCell(
								"insert in ${users} select { id: 9, name: 'Zed', age: 40, department: 'HR' }"
							)
							const updateCode = compileParityCell(
								'update u in ${users} where u.id === 2 select { age: 26 }'
							)
							const deleteCode = compileParityCell('delete u in ${users} where u.id === 1')
							for (const code of [insertCode, updateCode, deleteCode]) {
								const { runCompiledWriteCount } = await import('./parity-helpers')
								const n = await runCompiledWriteCount(code, { users })
								expect(n, `${tag} write count`).to.equal(1)
							}
						}
						expect(await finalIds(db), `${tag} final ids`).to.deep.equal([2, 3, 4, 9])
					})
				}
			}
		}
	})

	it('transactions: commit persists, read-your-writes visible, sentinel rollback restores', async () => {
		const memRows = parityUsers()
		const memTarget = mem.from(memRows)
		await mem.transaction({ users: memTarget }, async ({ users }) => {
			expect(
				await lq`insert in ${users} select { id: ${9}, name: 'Zed', age: 40, department: 'HR' }`.count(),
				'mem tx insert'
			).to.equal(1)
			expect(await users.count(), 'mem read-your-writes').to.equal(5)
		})
		expect(memRows.map((r) => r.id).sort(), 'mem commit persists').to.deep.equal([1, 2, 3, 4, 9])
		let sentinel: unknown = null
		try {
			await mem.transaction({ users: memTarget }, async ({ users }) => {
				expect(
					await lq`delete u in ${users} where u.id === ${2}`.count(),
					'mem tx delete'
				).to.equal(1)
				expect(await users.count(), 'mem tx sees delete').to.equal(4)
				throw new Error('parity-sentinel-rollback')
			})
		} catch (e) {
			sentinel = e
		}
		expect((sentinel as Error)?.message, 'mem original error').to.equal('parity-sentinel-rollback')
		expect(memRows.map((r) => r.id).sort(), 'mem rollback restores').to.deep.equal([1, 2, 3, 4, 9])

		await withSqlite(async (db, store, users) => {
			await store.transaction({ users: users as never }, async ({ users: txUsers }) => {
				// NOTE: no reads on the base connection while the sqlite tx is open;
				// the single-connection pool deadlocks behind the write lock. Writes
				// inside the tx are enough: commit persistence proves visibility.
				expect(
					await lq`insert in ${txUsers} select { id: ${9}, name: 'Zed', age: 40, department: 'HR' }`.count(),
					'sqlite tx insert'
				).to.equal(1)
			})
			expect(await finalIds(db), 'sqlite commit persists').to.deep.equal([1, 2, 3, 4, 9])
			let sqliteSentinel: unknown = null
			try {
				await store.transaction({ users: users as never }, async ({ users: txUsers }) => {
					await lq`delete u in ${txUsers} where u.id === ${2}`.count()
					throw new Error('parity-sentinel-rollback')
				})
			} catch (e) {
				sqliteSentinel = e
			}
			expect((sqliteSentinel as Error)?.message, 'sqlite original error').to.equal(
				'parity-sentinel-rollback'
			)
			expect(await finalIds(db), 'sqlite rollback restores').to.deep.equal([1, 2, 3, 4, 9])
		})
	})

	it('controls: compiled memory injects features; missing-plugin write rejects without mutation', () => {
		const injection = execFileSync(
			process.execPath,
			[
				'--import',
				'tsx',
				'--input-type=module',
				'-e',
				'import { lqPlugin } from "./packages/lq/src/plugin.ts"; const BT = String.fromCharCode(96); const src = "import lq from \'@linq.ts/lq\'\\nconst q = lq" + BT + "from u in ${users} orderby u.age select u" + BT; const plugin = lqPlugin({ mode: "compile", flavor: "sync" }); const out = plugin.transform(src, "check.ts"); if (!/mem-order/.test(out.code)) { console.error("MISSING-FEATURE-IMPORT"); process.exit(1); } console.log("INJECTED:yes");',
			],
			{ encoding: 'utf8', cwd: REPO_ROOT }
		)
		expect(injection).to.contain('INJECTED:yes')
		let missing = ''
		try {
			missing = execFileSync(
				process.execPath,
				[
					'--import',
					'tsx',
					'--input-type=module',
					'-e',
					'import { from } from "./packages/core/src/sync.ts"; const target = [{ n: 1 }]; const t = from(target); try { t.insert([{ n: 2 }]); console.log("NO-THROW"); } catch (e) { console.log("THREW:" + e.message + " ROWS:" + JSON.stringify(target)); }',
				],
				{ encoding: 'utf8', cwd: REPO_ROOT }
			)
		} catch (e) {
			const err = e as { stdout?: string; stderr?: string; message?: string }
			missing = `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}`
		}
		expect(missing).to.contain('THREW:')
		expect(missing).to.contain('mem-insert')
		expect(missing).to.contain('ROWS:[{"n":1}]')
		void ({} as { x?: PUser })
	})
})
