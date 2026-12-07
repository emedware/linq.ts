import { expect } from 'chai'
import knex, { type Knex } from 'knex'
import { KnexStore } from '../src/index'

interface Target {
	id: number
	name: string
	gifts: number
}

interface Source {
	id: number
	total: number
}

async function throwsWith(fn: () => Promise<unknown>, part: string): Promise<void> {
	try {
		await fn()
	} catch (e) {
		expect(String((e as Error)?.message ?? e)).to.contain(part)
		return
	}
	expect.fail(`expected error containing: ${part}`)
}

/** Compile-only checks: a pg-dialect instance builds SQL without a live server. */
describe('knex-merge compile', () => {
	let db: Knex
	let provider: KnexStore

	before(() => {
		db = knex({ client: 'pg' })
		provider = new KnexStore(db)
	})

	after(async () => {
		await db.destroy().catch(() => {})
	})

	it('rejects non-equijoin matches before writing', async () => {
		const t = provider.table<Target>('targets')
		await throwsWith(
			() =>
				provider.execute(t, {
					kind: 'mergeFrom',
					source: provider.from<Source>('src'),
					match: (target, source) => target.id > source.id,
					whenMatched: () => ({ gifts: 0 }),
				}),
			'equality conjuncts'
		)
	})

	it('rejects untranslatable action expressions before writing', async () => {
		const t = provider.table<Target>('targets')
		const evil = 1
		await throwsWith(
			() =>
				provider.execute(t, {
					kind: 'mergeFrom',
					source: provider.from<Source>('src'),
					match: (target, source) => target.id === source.id,
					whenMatched: (_target, source) => ({ gifts: source.total + evil }),
				}),
			'cannot be compiled'
		)
	})

	it('rejects incompatible source owners before writing', async () => {
		const otherDb = knex({ client: 'pg' })
		const other = new KnexStore(otherDb)
		const t = provider.table<Target>('targets')
		try {
			await throwsWith(
				() =>
					provider.execute(t, {
						kind: 'mergeFrom',
						source: other.from<Source>('src'),
						match: (target, source) => target.id === source.id,
						whenMatched: () => ({ gifts: 0 }),
					}),
				'incompatible'
			)
		} finally {
			await otherDb.destroy().catch(() => {})
		}
	})

	it('compiles grouped update + mixed insert/update into one parameterized MERGE', async () => {
		const recorded: { sql: string; bindings: unknown[] }[] = []
		const fakeExec = Object.assign(
			(_table: string) => ({
				select: () => ({
					forUpdate: async () => [{ id: 1, name: 'a', gifts: 1 }],
				}),
			}),
			{
				raw: async (sql: string, bindings: unknown[] = []) => {
					recorded.push({ sql, bindings: [...bindings] })
					if (sql.startsWith('SHOW server_version_num'))
						return { rows: [{ server_version_num: '170000' }] }
					if (sql.startsWith('select * from'))
						return {
							rows: [
								{ id: 1, total: 10 },
								{ id: 9, total: 99 },
							],
						}
					if (sql.startsWith('merge into')) return { rows: [], rowCount: 2 }
					throw new Error(`unexpected sql: ${sql}`)
				},
			}
		)
		const stubDb = knex({ client: 'pg' })
		// `transaction` is a non-writable own property on knex instances (configurable),
		// so redefine it to feed the merge runner a recording fake connection.
		Object.defineProperty(stubDb, 'transaction', {
			value: async (cb: (trx: unknown) => unknown) => cb(fakeExec),
			configurable: true,
		})
		try {
			const stubProvider = new KnexStore(stubDb)
			const t = stubProvider.table<Target>('targets')
			const source = stubProvider.from<{ id: number; gifts: number }>('raw_scores').groupBy(
				(r) => r.id,
				(key, g) => ({ id: key, total: g.sum((x) => x.gifts) })
			)
			const n = await stubProvider.execute(t, {
				kind: 'mergeFrom',
				source: source as never,
				match: (target, s) => target.id === (s as unknown as Source).id,
				whenMatched: (_t, s) => ({ gifts: (s as unknown as Source).total }),
				whenNotMatched: (s) => ({
					id: (s as unknown as Source).id,
					name: 'n',
					gifts: (s as unknown as Source).total,
				}),
			})
			expect(n).to.equal(2)
			const merge = recorded.find((r) => r.sql.startsWith('merge into'))
			expect(merge, 'expected a MERGE statement').to.not.equal(undefined)
			expect(merge!.sql).to.contain('merge into ?? as __t using (')
			expect(merge!.sql).to.contain('when matched then update set')
			expect(merge!.sql).to.contain('when not matched then insert')
			expect(merge!.sql).to.not.contain('undefined')
			// Target table first, then source subquery bindings, then match/action bindings.
			expect(merge!.bindings[0]).to.equal('targets')
			// No client-side source transfer: exactly one SELECT preflight + one MERGE.
			expect(recorded.filter((r) => r.sql.startsWith('select * from'))).to.have.length(1)
			expect(recorded.filter((r) => r.sql.startsWith('merge into'))).to.have.length(1)
		} finally {
			await stubDb.destroy().catch(() => {})
		}
	})

	it('reports MERGE ... RETURNING rows on pg 17+', async () => {
		const fakeExec = Object.assign(
			(_table: string) => ({
				select: () => ({
					forUpdate: async () => [{ id: 1, name: 'a', gifts: 1 }],
				}),
			}),
			{
				raw: async (sql: string, _bindings: unknown[]) => {
					if (sql.startsWith('SHOW server_version_num'))
						return { rows: [{ server_version_num: '170000' }] }
					if (sql.startsWith('select * from')) return { rows: [{ id: 1, total: 10 }] }
					if (sql.startsWith('merge into')) {
						expect(sql).to.contain('returning __t.*')
						return { rows: [{ id: 1, name: 'a', gifts: 10 }] }
					}
					throw new Error(`unexpected sql: ${sql}`)
				},
			}
		)
		const stubDb = knex({ client: 'pg' })
		// `transaction` is a non-writable own property on knex instances (configurable),
		// so redefine it to feed the merge runner a recording fake connection.
		Object.defineProperty(stubDb, 'transaction', {
			value: async (cb: (trx: unknown) => unknown) => cb(fakeExec),
			configurable: true,
		})
		try {
			const stubProvider = new KnexStore(stubDb)
			const t = stubProvider.table<Target>('targets')
			const out = await stubProvider.executeReturning(t, {
				kind: 'mergeFrom',
				source: stubProvider.from<Source>('src'),
				match: (target, s) => target.id === s.id,
				whenMatched: (_t, s) => ({ gifts: s.total }),
			})
			expect(out).to.have.length(1)
			expect(out[0]).to.deep.equal({ id: 1, name: 'a', gifts: 10 })
		} finally {
			await stubDb.destroy().catch(() => {})
		}
	})
})

/**
 * PostgreSQL integration for SQL-native `mergeFrom` (grouped update + mixed
 * insert/update). Reads `PG_CONNECTION_STRING` from the environment — `mocha`
 * loads the repo-root `.env` via Node's `--env-file-if-exists` (see
 * `.mocharc.json`; real env vars win, so CI can inject its own).
 * Skips when unset or when no PostgreSQL 15+ server is reachable / the `pg` driver is not
 * installed (e.g. in CI without a pg service).
 */
describe('knex-merge pg', () => {
	let db: Knex | null = null
	let provider: KnexStore | null = null
	let available = false

	before(async function () {
		this.timeout(15000)
		const connectionString = process.env.PG_CONNECTION_STRING
		if (!connectionString) {
			return
		}
		let knexFactory: typeof import('knex').default
		try {
			knexFactory = (await import('knex')).default
			await import('pg')
		} catch {
			return
		}
		try {
			db = knexFactory({ client: 'pg', connection: connectionString })
			const versionRow = (await db.raw('SHOW server_version_num')) as unknown as {
				rows?: { server_version_num?: string }[]
			}
			const versionNum = Number(versionRow?.rows?.[0]?.server_version_num ?? 0)
			if (!Number.isFinite(versionNum) || versionNum < 150000) {
				await db.destroy()
				db = null
				return
			}
			provider = new KnexStore(db)
			available = true
		} catch {
			if (db) await db.destroy().catch(() => {})
			db = null
		}
	})

	after(async () => {
		if (db) await db.destroy()
	})

	beforeEach(async () => {
		if (!available || !db) return
		await db.schema.dropTableIfExists('merge_targets')
		await db.schema.createTable('merge_targets', (t) => {
			t.integer('id').primary()
			t.string('name')
			t.integer('gifts')
		})
		await db('merge_targets').insert([
			{ id: 1, name: 'a', gifts: 1 },
			{ id: 2, name: 'b', gifts: 2 },
		])
	})

	it('updates matched rows and inserts unmatched rows in one command', async function () {
		if (!available || !db || !provider) return this.skip()
		const t = provider.table<Target>('merge_targets')
		const matched = provider
			.from<{ id: number; gifts: number }>('merge_targets')
			.where((r) => r.id === 1)
			.select((r) => ({ id: r.id, total: r.gifts as unknown as number }))
		const unmatched = provider
			.from<{ id: number; gifts: number }>('merge_targets')
			.where((r) => r.id === 2)
			.select((r) => ({ id: 9 as unknown as number, total: r.gifts as unknown as number }))
		const source = matched.union(unmatched)
		const n = await provider.execute(t, {
			kind: 'mergeFrom',
			source: source as never,
			match: (target, source) => target.id === (source as unknown as Source).id,
			whenMatched: (_target, source) => ({ gifts: (source as unknown as Source).total + 100 }),
			whenNotMatched: (source) => ({
				id: (source as unknown as Source).id,
				name: 'n',
				gifts: (source as unknown as Source).total,
			}),
		})
		expect(n).to.equal(2)
		expect(await db('merge_targets').select('*').orderBy('id')).to.deep.equal([
			{ id: 1, name: 'a', gifts: 101 },
			{ id: 2, name: 'b', gifts: 2 },
			{ id: 9, name: 'n', gifts: 2 },
		])
	})

	it('grouped source supplies one total per key without client transfer', async function () {
		if (!available || !db || !provider) return this.skip()
		const t = provider.table<Target>('merge_targets')
		const source = provider.from<{ id: number; gifts: number }>('merge_targets').groupBy(
			(r) => r.id,
			(key, g) => ({ id: key, total: g.sum((x) => x.gifts) })
		)
		const n = await provider.execute(t, {
			kind: 'mergeFrom',
			source: source as never,
			match: (target, s) => target.id === (s as unknown as Source).id,
			whenMatched: (_t, s) => ({ gifts: (s as unknown as Source).total }),
		})
		expect(n).to.equal(2)
		expect(await db('merge_targets').select('*').orderBy('id')).to.deep.equal([
			{ id: 1, name: 'a', gifts: 1 },
			{ id: 2, name: 'b', gifts: 2 },
		])
	})

	it('duplicate match keys reject without changing the target', async function () {
		if (!available || !db || !provider) return this.skip()
		const t = provider.table<Target>('merge_targets')
		try {
			await provider.execute(t, {
				kind: 'mergeFrom',
				source: provider.from<Target>('merge_targets').select((r) => ({
					id: 1 as unknown as number,
					total: r.gifts as unknown as number,
				})) as never,
				match: (target, s) => target.id === (s as unknown as Source).id,
				whenMatched: (_t, _s) => ({ gifts: 0 }),
			})
			expect.fail('expected duplicate-source rejection')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('duplicate')
		}
		expect(await db('merge_targets').select('*').orderBy('id')).to.deep.equal([
			{ id: 1, name: 'a', gifts: 1 },
			{ id: 2, name: 'b', gifts: 2 },
		])
	})
})
