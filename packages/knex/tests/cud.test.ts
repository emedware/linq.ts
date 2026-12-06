import { MemCrudProvider } from '@linq.ts/core/provide'
import { expect } from 'chai'
import knex, { type Knex } from 'knex'
import { KnexCrudProvider, KnexCrudSource, type KnexTransaction } from '../src/index'

interface Child {
	id: number
	name: string
	age: number
	gifts: number
	dept?: string | null
}

const SEED: Child[] = [
	{ id: 1, name: 'a', age: 11, gifts: 1, dept: 'HR' },
	{ id: 2, name: 'b', age: 9, gifts: 2, dept: null },
	{ id: 3, name: 'c', age: 12, gifts: 3, dept: 'HR' },
]

async function throwsWith(fn: () => Promise<unknown>, part: string): Promise<void> {
	try {
		await fn()
	} catch (e) {
		expect(String((e as Error)?.message ?? e)).to.contain(part)
		return
	}
	expect.fail(`expected error containing: ${part}`)
}

describe('knex-crud', () => {
	let db: Knex
	let provider: KnexCrudProvider

	before(async () => {
		db = knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
		await db.schema.createTable('children', (t: Knex.TableBuilder) => {
			t.increments('id')
			t.string('name')
			t.integer('age')
			t.integer('gifts')
			t.string('dept').nullable()
		})
		provider = new KnexCrudProvider(db)
	})

	after(async () => {
		await db.destroy()
	})

	beforeEach(async () => {
		await db('children').delete()
		await db('children').insert(SEED)
	})

	function target() {
		return provider.table<Child>('children')
	}

	/** Raw-DB ground truth: independent of provider decoding. Normalizes sqlite's
	 * round-trip (columns never assigned come back as missing keys, not null). */
	async function readChildrenRaw(): Promise<Child[]> {
		const rows = (await db('children').select('*').orderBy('id')) as Record<string, unknown>[]
		return rows.map((r) => ({
			id: r.id,
			name: r.name,
			age: r.age,
			gifts: r.gifts,
			dept: (r.dept ?? null) as string | null,
		})) as Child[]
	}

	async function expectChildren(expected: Child[]): Promise<void> {
		expect(await readChildrenRaw()).to.deep.equal(expected)
	}

	it('root and views share owner; only the root has a handle', () => {
		const t = target()
		expect(t.owner).to.equal(provider.owner)
		expect(t.handle).to.equal('children')
		const chained = t.where((c) => c.age > 10)
		expect(chained.owner).to.equal(provider.owner)
		expect('handle' in chained).to.equal(false)
		expect(t).to.be.instanceOf(KnexCrudSource)
	})
	it('rejects cross-provider targets without changing the table', async () => {
		const other = new KnexCrudProvider(db)
		const before = await readChildrenRaw()
		await throwsWith(
			() =>
				provider.execute(other.table<Child>('children'), {
					kind: 'insert',
					rows: [{ id: 7, name: 'x', age: 1, gifts: 0 }],
				}),
			'another CUD executor'
		)
		await expectChildren(before)
	})

	it('insert persists the exact row', async () => {
		const t = target()
		expect(
			await provider.execute(t, {
				kind: 'insert',
				rows: [{ id: 4, name: 'd', age: 5, gifts: 0 }],
			})
		).to.equal(1)
		await expectChildren([...SEED, { id: 4, name: 'd', age: 5, gifts: 0, dept: null }])
	})

	it('partial match updates only the matched rows', async () => {
		const t = target()
		expect(
			await provider.execute(t, { kind: 'update', match: { id: 1 }, patch: { gifts: 10 } })
		).to.equal(1)
		await expectChildren([
			{ id: 1, name: 'a', age: 11, gifts: 10, dept: 'HR' },
			{ id: 2, name: 'b', age: 9, gifts: 2, dept: null },
			{ id: 3, name: 'c', age: 12, gifts: 3, dept: 'HR' },
		])
	})

	it('predicate match updates every matching row', async () => {
		const t = target()
		expect(
			await provider.execute(t, { kind: 'update', match: (c) => c.age > 10, patch: { gifts: 11 } })
		).to.equal(2)
		await expectChildren([
			{ id: 1, name: 'a', age: 11, gifts: 11, dept: 'HR' },
			{ id: 2, name: 'b', age: 9, gifts: 2, dept: null },
			{ id: 3, name: 'c', age: 12, gifts: 11, dept: 'HR' },
		])
	})

	it('delete removes only matched rows', async () => {
		const t = target()
		expect(await provider.execute(t, { kind: 'delete', match: (c) => c.age < 10 })).to.equal(1)
		await expectChildren([
			{ id: 1, name: 'a', age: 11, gifts: 1, dept: 'HR' },
			{ id: 3, name: 'c', age: 12, gifts: 3, dept: 'HR' },
		])
	})

	it('upsert hit patches, miss inserts the supplied row', async () => {
		const t = target()
		expect(
			await provider.execute(t, {
				kind: 'upsert',
				match: { id: 1 },
				insert: { id: 1, name: 'n', age: 1, gifts: 0 },
				patch: { name: 'a2' },
			})
		).to.equal(1)
		await expectChildren([
			{ id: 1, name: 'a2', age: 11, gifts: 1, dept: 'HR' },
			{ id: 2, name: 'b', age: 9, gifts: 2, dept: null },
			{ id: 3, name: 'c', age: 12, gifts: 3, dept: 'HR' },
		])
		expect(
			await provider.execute(t, {
				kind: 'upsert',
				match: { id: 9 },
				insert: { id: 9, name: 'n', age: 7, gifts: 0 },
				patch: { name: 'ignored' },
			})
		).to.equal(1)
		await expectChildren([
			{ id: 1, name: 'a2', age: 11, gifts: 1, dept: 'HR' },
			{ id: 2, name: 'b', age: 9, gifts: 2, dept: null },
			{ id: 3, name: 'c', age: 12, gifts: 3, dept: 'HR' },
			{ id: 9, name: 'n', age: 7, gifts: 0, dept: null },
		])
	})

	it('partial match ignores undefined and matches null', async () => {
		const t = target()
		expect(
			await provider.execute(t, {
				kind: 'update',
				match: { dept: null, name: undefined as unknown as string },
				patch: { gifts: 99 },
			})
		).to.equal(1)
		await expectChildren([
			{ id: 1, name: 'a', age: 11, gifts: 1, dept: 'HR' },
			{ id: 2, name: 'b', age: 9, gifts: 99, dept: null },
			{ id: 3, name: 'c', age: 12, gifts: 3, dept: 'HR' },
		])
	})

	it('function patch computes per-row values and persists them', async () => {
		const t = target()
		const out = await provider.executeReturning(t, {
			kind: 'update',
			match: (c) => c.age > 10,
			patch: (c) => ({ gifts: c.gifts + 1 }),
		})
		expect(out.map((r) => r.id).sort()).to.deep.equal([1, 3])
		expect(out.find((r) => r.id === 1)!.gifts).to.equal(2)
		expect(out.find((r) => r.id === 3)!.gifts).to.equal(4)
		// Returned snapshots match the stored rows.
		await expectChildren([
			{ id: 1, name: 'a', age: 11, gifts: 2, dept: 'HR' },
			{ id: 2, name: 'b', age: 9, gifts: 2, dept: null },
			{ id: 3, name: 'c', age: 12, gifts: 4, dept: 'HR' },
		])
	})

	it('function patch without row identity rejects with zero mutation', async () => {
		await db.schema.createTable('noids', (t: Knex.TableBuilder) => {
			t.string('name')
			t.integer('age')
			t.integer('gifts')
		})
		try {
			await db('noids').insert([
				{ name: 'a', age: 11, gifts: 1 },
				{ name: 'b', age: 12, gifts: 2 },
			])
			const t = provider.table<{ name: string; age: number; gifts: number }>('noids')
			const before = await db('noids').select('*').orderBy('name')
			await throwsWith(
				() =>
					provider.execute(t, {
						kind: 'update',
						match: (c) => c.age > 10,
						patch: (c) => ({ gifts: c.gifts + 1 }),
					}),
				'unique `id`'
			)
			expect(await db('noids').select('*').orderBy('name')).to.deep.equal(before)
		} finally {
			await db.schema.dropTable('noids')
		}
	})

	it('expected one rejects zero/multi matches with zero mutation', async () => {
		const t = target()
		const before = await readChildrenRaw()
		await throwsWith(
			() =>
				provider.execute(t, {
					kind: 'update',
					match: (c) => c.dept === 'HR',
					patch: { gifts: 0 },
					expected: 'one',
				}),
			'one'
		)
		await throwsWith(
			() => provider.execute(t, { kind: 'delete', match: { id: 99 }, expected: 'one' }),
			'one'
		)
		await expectChildren(before)
	})
	it('executeReturning insert post-image equals the stored row', async () => {
		const t = target()
		const inserted = await provider.executeReturning(t, {
			kind: 'insert',
			rows: [{ id: 5, name: 'e', age: 6, gifts: 0 }],
		})
		expect(inserted).to.have.length(1)
		// Returned snapshots are clones: mutating them touches nothing stored.
		inserted[0].name = 'MUT'
		await expectChildren([...SEED, { id: 5, name: 'e', age: 6, gifts: 0, dept: null }])
	})

	it('executeReturning update post-image equals the stored row', async () => {
		const t = target()
		const updated = await provider.executeReturning(t, {
			kind: 'update',
			match: { id: 1 },
			patch: { gifts: 42 },
		})
		expect(updated.map((r) => r.gifts)).to.deep.equal([42])
		await expectChildren([
			{ id: 1, name: 'a', age: 11, gifts: 42, dept: 'HR' },
			{ id: 2, name: 'b', age: 9, gifts: 2, dept: null },
			{ id: 3, name: 'c', age: 12, gifts: 3, dept: 'HR' },
		])
	})

	it('executeReturning delete gives pre-images and removes those rows', async () => {
		const t = target()
		const removed = await provider.executeReturning(t, { kind: 'delete', match: (c) => c.age > 10 })
		expect(removed).to.deep.equal([
			{ id: 1, name: 'a', age: 11, gifts: 1, dept: 'HR' },
			{ id: 3, name: 'c', age: 12, gifts: 3, dept: 'HR' },
		])
		await expectChildren([{ id: 2, name: 'b', age: 9, gifts: 2, dept: null }])
	})

	it('transaction commit persists, rollback discards, settled rejects', async () => {
		const t = target()
		const trx = await provider.beginTransaction()
		expect(trx.owner).to.equal(provider.owner)
		await trx.execute(t, { kind: 'insert', rows: [{ id: 9, name: 'n', age: 1, gifts: 0 }] })
		// NOTE: no reads on the base connection while the sqlite transaction is open —
		// the single-connection pool would deadlock behind the write lock.
		await trx.commit()
		await expectChildren([...SEED, { id: 9, name: 'n', age: 1, gifts: 0, dept: null }])
		await throwsWith(
			() => trx.execute(t, { kind: 'delete', match: {}, allowFullTable: true }),
			'committed or rolled back'
		)
		const trx2: KnexTransaction = await provider.beginTransaction()
		await trx2.execute(t, { kind: 'insert', rows: [{ id: 10, name: 'm', age: 1, gifts: 0 }] })
		await trx2.rollback()
		await expectChildren([...SEED, { id: 9, name: 'n', age: 1, gifts: 0, dept: null }])
		await throwsWith(() => trx2.commit(), 'committed or rolled back')
	})

	it('cross-owner targets reject inside transactions without mutation', async () => {
		const other = new KnexCrudProvider(db)
		const before = await readChildrenRaw()
		const trx = await provider.beginTransaction()
		try {
			await throwsWith(
				() =>
					trx.execute(other.table<Child>('children'), {
						kind: 'insert',
						rows: [{ id: 1, name: 'x', age: 1, gifts: 0 }],
					}),
				'another CUD executor'
			)
		} finally {
			await trx.rollback()
		}
		await expectChildren(before)
	})

	it('mergeFrom rejects on sqlite with zero mutation', async () => {
		const t = target()
		const before = await readChildrenRaw()
		await throwsWith(
			() =>
				provider.execute(t, {
					kind: 'mergeFrom',
					source: provider.from<Child>('children'),
					match: (target, source) => target.id === source.id,
					whenMatched: (_target, source) => ({ gifts: source.gifts }),
				}),
			'PostgreSQL'
		)
		await expectChildren(before)
	})

	it('deleteFrom removes only source hits via one DELETE WHERE EXISTS', async () => {
		const t = target()
		await db('gone')
			.delete()
			.catch(() => {})
		await db.schema.dropTableIfExists('gone')
		await db.schema.createTable('gone', (b: Knex.TableBuilder) => {
			b.integer('id')
		})
		await db('gone').insert([{ id: 1 }, { id: 3 }])
		try {
			expect(
				await provider.execute(t, {
					kind: 'deleteFrom',
					source: provider.from<{ id: number }>('gone'),
					match: (target, source) => target.id === source.id,
				})
			).to.equal(2)
			await expectChildren([{ id: 2, name: 'b', age: 9, gifts: 2, dept: null }])
			await db('gone').delete()
			await db('gone').insert([{ id: 2 }])
			await db('children').insert([{ id: 9, name: 'n', age: 1, gifts: 0 }])
			const removed = await provider.executeReturning(t, {
				kind: 'deleteFrom',
				source: provider.from<{ id: number }>('gone'),
				match: (target, source) => target.id === source.id,
			})
			expect(removed).to.deep.equal([{ id: 2, name: 'b', age: 9, gifts: 2, dept: null }])
			await expectChildren([{ id: 9, name: 'n', age: 1, gifts: 0, dept: null }])
		} finally {
			await db.schema.dropTableIfExists('gone')
		}
	})

	it('deleteFrom guards: whole-table, incompatible source, untranslatable match', async () => {
		const t = target()
		const before = await readChildrenRaw()
		await db.schema.dropTableIfExists('gone')
		await db.schema.createTable('gone', (b: Knex.TableBuilder) => {
			b.integer('id')
		})
		await db('gone').insert(SEED.map((r) => ({ id: r.id })))
		try {
			// Dynamic whole-table (hit-set covers every row) rejects without opt-in.
			await throwsWith(
				() =>
					provider.execute(t, {
						kind: 'deleteFrom',
						source: provider.from<{ id: number }>('gone'),
						match: (target, source) => target.id === source.id,
					}),
				'allowFullTable'
			)
			await expectChildren(before)
			// Incompatible (non-Knex) source rejects before mutation.
			const foreign = MemCrudProvider.instance
			await throwsWith(
				() =>
					provider.execute(t, {
						kind: 'deleteFrom',
						source: foreign.from([{ id: 1 }]),
						match: (target, source) => target.id === (source as { id: number }).id,
					}),
				'compatible Knex query source'
			)
			await expectChildren(before)
			// Untranslatable match rejects before mutation.
			await throwsWith(
				() =>
					provider.execute(t, {
						kind: 'deleteFrom',
						source: provider.from<{ id: number }>('gone'),
						match: ((_target: Child, _source: { id: number }) =>
							String(_target.id).startsWith('x')) as never,
					}),
				'cannot be compiled'
			)
			await expectChildren(before)
		} finally {
			await db.schema.dropTableIfExists('gone')
		}
	})

	it('unsupported merge shapes reject with zero mutation', async () => {
		const t = target()
		const before = await readChildrenRaw()
		const foreign = MemCrudProvider.instance
		await throwsWith(
			() =>
				provider.execute(t, {
					kind: 'mergeFrom',
					source: foreign.from([{ id: 1 }]),
					match: (target, source) => target.id === (source as { id: number }).id,
					whenMatched: () => ({ gifts: 0 }),
				}),
			'dialect'
		)
		await expectChildren(before)
	})
})
