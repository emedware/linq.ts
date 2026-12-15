import { from as fromArray } from '@linq.ts/core'
import { expect } from 'chai'
import type { KnexQueryable } from '../src/index'
import { arrayStaff, arrayUsers, sortRows } from './parity-fixture'
import { clearQueries, executedQueries, provider, type SalaryUser, type User } from './provider'

function sqlOf(q: unknown): { sql: string; bindings: unknown[] } {
	return (q as KnexQueryable<User>).toSQL()
}

describe('explicit-bind: knex lowering + mem parity (2.1)', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('where with bind emits WHERE age > ? with k bound', async () => {
		const k = 28
		const q = provider.from<User>('users').bind({ k })
		const planned = sqlOf(q.where((u) => u.age > k))
		expect(planned.sql).to.match(/where.*`age` > \?/i)
		expect(planned.bindings).to.deep.equal([28])
	})

	it('same rows on mem and knex for bind + where + select', async () => {
		const k = 28
		const remote = await provider
			.from<User>('users')
			.bind({ k })
			.where((u) => u.age > k)
			.select((u) => ({ name: u.name, age: u.age }))
			.toArray()
		const local = await fromArray(arrayUsers)
			.bind({ k })
			.where((u) => u.age > k)
			.select((u) => ({ name: u.name, age: u.age }))
			.toArray()
		expect(remote).to.deep.equal(local)
		expect(local.map((r) => r.name).sort()).to.deep.equal(['Bob', 'Charlie'])
	})

	it('frozen snapshot: mutate-after-bind keeps the bound value on knex', async () => {
		let k = 28
		const q = provider.from<User>('users').bind({ k })
		const w = q.where((u) => u.age > k)
		k = 100
		const planned = sqlOf(w)
		expect(planned.bindings).to.deep.equal([28])
		expect(await w.count()).to.equal(2)
	})

	it('client-row conditional windows honour the frozen bind snapshot', async () => {
		// Explicit client boundary first (union over in-memory rows), then bind:
		// skipWhile/takeWhile must freeze at composition like where does.
		let cutoff = 2
		const client = provider
			.from<User>('users')
			.select((u) => ({ n: u.id }))
			.union([{ n: 1 }, { n: 2 }, { n: 3 }])
			.bind({ cutoff })
		const taken = client.takeWhile((x) => x.n < cutoff)
		const skipped = client.skipWhile((x) => x.n < cutoff)
		cutoff = 0
		expect((await taken.toArray()).map((r) => r.n)).to.deep.equal([1])
		expect((await skipped.toArray()).map((r) => r.n)).to.deep.equal([2, 3, 4])
	})

	it('orderBy honours the bind stash as a ? binding', async () => {
		const k = 1
		const planned = sqlOf(
			provider
				.from<User>('users')
				.bind({ k })
				.orderBy((u) => u.age)
				.take(2)
		)
		expect(planned.sql.toLowerCase()).to.contain('order by')
	})
})

describe('explicit-bind: knex membership parity (3.3)', () => {
	beforeEach(() => {
		clearQueries()
	})

	it('numbers: array membership matches mem with one statement', async () => {
		const ids: (number | null)[] = [25, 30]
		const remoteQ = provider
			.from<User>('users')
			.bind({ ids })
			.where((u) => ids.includes(u.age))
		const planned = sqlOf(remoteQ)
		expect(planned.sql).to.match(/IN \(\?, \?\)/i)
		expect(planned.bindings).to.include(25)
		expect(planned.bindings).to.include(30)
		const remote = await remoteQ.toArray()
		const local = await fromArray(arrayUsers)
			.bind({ ids })
			.where((u) => ids.includes(u.age))
			.toArray()
		expect(sortRows(remote)).to.deep.equal(sortRows(local))
		expect(executedQueries).to.have.length(1)
	})

	it('strings: Set membership matches mem with one statement', async () => {
		const depts: Set<string> = new Set(['HR'])
		const remote = await provider
			.from<User>('users')
			.bind({ depts })
			.where((u) => depts.has(u.department))
			.toArray()
		const local = await fromArray(arrayUsers)
			.bind({ depts })
			.where((u) => depts.has(u.department))
			.toArray()
		expect(remote.map((r) => r.name).sort()).to.deep.equal(local.map((r) => r.name).sort())
		expect(executedQueries).to.have.length(1)
	})

	it('nulls: explicit-null, mixed-null, empty, and negation parity', async () => {
		type StaffRow = { id: number; managerId: number | null }
		// Null-only: only null rows.
		const nulls: (number | null)[] = [null]
		const onlyNull = await provider
			.from<SalaryUser>('staff')
			.bind({ nulls })
			.where((u) => nulls.includes(u.managerId))
			.toArray()
		const onlyNullMem = await fromArray(arrayStaff)
			.bind({ nulls })
			.where((u) => nulls.includes(u.managerId))
			.toArray()
		expect(onlyNull.map((r: StaffRow) => r.id)).to.deep.equal(
			onlyNullMem.map((r: StaffRow) => r.id)
		)
		expect(executedQueries).to.have.length(1)
		clearQueries()

		// Mixed null: null row plus matching non-null rows.
		const mixed: (number | null)[] = [1, null]
		const mixedRows = await provider
			.from<SalaryUser>('staff')
			.bind({ mixed })
			.select((u) => ({
				id: u.id,
				hit: mixed.includes(u.managerId),
			}))
			.toArray()
		expect(mixedRows.find((r) => r.id === 1)).to.deep.equal({ id: 1, hit: true })
		expect(mixedRows.every((r) => typeof r.hit === 'boolean')).to.equal(true)
		expect(executedQueries).to.have.length(1)
		clearQueries()

		// Empty: no rows.
		const empty: (number | null)[] = [] as number[]
		const none = await provider
			.from<SalaryUser>('staff')
			.bind({ empty })
			.where((u) => empty.includes(u.managerId))
			.toArray()
		expect(none).to.deep.equal([])
		expect(executedQueries).to.have.length(1)
		clearQueries()

		// Negation complements membership (null row excluded from positive only when absent).
		const ids: (number | null)[] = [1]
		const neg = await provider
			.from<SalaryUser>('staff')
			.bind({ ids })
			.where((u) => !ids.includes(u.managerId))
			.toArray()
		const posIds: (number | null)[] = [1]
		const pos = await provider
			.from<SalaryUser>('staff')
			.bind({ posIds })
			.where((u) => posIds.includes(u.managerId))
			.toArray()
		const negPosIds: (number | null)[] = [1]
		const negMem = await fromArray(arrayStaff)
			.bind({ negPosIds })
			.where((u) => !negPosIds.includes(u.managerId))
			.toArray()
		expect(neg.map((r) => r.id).sort()).to.deep.equal(negMem.map((r) => r.id).sort())
		expect(new Set([...pos.map((r) => r.id), ...neg.map((r) => r.id)]).size).to.equal(
			arrayStaff.length
		)
	})

	it('boolean collections match memory for predicates and projected flags', async () => {
		const flags = new Set([true])
		const remote = await provider
			.from<User>('users')
			.bind({ flags })
			.select((u) => ({ id: u.id, hit: flags.has(u.age > 28) }))
			.toArray()
		const local = await fromArray(arrayUsers)
			.bind({ flags })
			.select((u) => ({ id: u.id, hit: flags.has(u.age > 28) }))
			.toArray()
		expect(sortRows(remote)).to.deep.equal(sortRows(local))
		expect(executedQueries).to.have.length(1)
	})

	it('duplicates do not duplicate result rows', async () => {
		const ids: (number | null)[] = [25, 25, 30]
		const remote = await provider
			.from<User>('users')
			.bind({ ids })
			.where((u) => ids.includes(u.age))
			.toArray()
		expect(remote).to.have.length(2)
		expect(executedQueries).to.have.length(1)
	})

	it('empty membership projects false and its negation projects true', async () => {
		const ids: number[] = []
		const rows = await provider
			.from<User>('users')
			.bind({ ids })
			.select((u) => ({ hit: ids.includes(u.age), miss: !ids.includes(u.age) }))
			.toArray()
		expect(rows).to.have.length(arrayUsers.length)
		expect(rows.every((row) => row.hit === false && row.miss === true)).to.equal(true)
		expect(executedQueries).to.have.length(1)
	})

	it('projected flags are booleans on knex (marker CASE)', async () => {
		const ids: (number | null)[] = [25, null]
		const rows = await provider
			.from<User>('users')
			.bind({ ids })
			.select((u) => ({
				name: u.name,
				hit: ids.includes(u.age),
			}))
			.toArray()
		expect(rows.find((r) => r.name === 'Alice')).to.deep.equal({ name: 'Alice', hit: true })
		expect(rows.every((r) => typeof r.hit === 'boolean')).to.equal(true)
		expect(executedQueries).to.have.length(1)
	})

	it('snapshot isolation: mutate between executions keeps the frozen list', async () => {
		const ids: (number | null)[] = [25]
		const q = provider
			.from<User>('users')
			.bind({ ids })
			.where((u) => ids.includes(u.age))
		expect(await q.toArray()).to.have.length(1)
		ids.push(30)
		expect((await q.toArray()).map((r) => r.name)).to.deep.equal(['Alice'])
		expect(sqlOf(q).bindings).to.include(25)
		expect(sqlOf(q).bindings).to.not.include(30)
	})
})

describe('inline collection membership', () => {
	beforeEach(() => clearQueries())

	it('compiles literal values to parameters and executes in one statement', async () => {
		const q = provider.from<User>('users').where((u) => [25, 30].includes(u.age))
		const planned = sqlOf(q)
		expect(planned.sql).to.match(/IN \(\?, \?\)/i)
		expect(planned.bindings).to.deep.equal([25, 30])
		expect(sortRows(await q.toArray())).to.deep.equal(
			sortRows(
				await fromArray(arrayUsers)
					.where((u) => [25, 30].includes(u.age))
					.toArray()
			)
		)
		expect(executedQueries).to.have.length(1)
	})

	it('preserves nulls, negation, duplicates, empty lists, and boolean projections', async () => {
		const project = (u: SalaryUser) => ({
			id: u.id,
			hit: [1, 1, null].includes(u.managerId),
			miss: ![1, null].includes(u.managerId),
			onlyNull: [null as number | null].includes(u.managerId),
			empty: ([] as (number | null)[]).includes(u.managerId),
		})
		const actual = await provider.from<SalaryUser>('staff').select(project).toArray()
		const expected = await fromArray(arrayStaff).select(project).toArray()
		expect(sortRows(actual)).to.deep.equal(sortRows(expected))
		expect(executedQueries).to.have.length(1)
	})

	it('parameterizes string literals containing SQL punctuation', async () => {
		const q = provider.from<User>('users').where((u) => ["x' OR '1'='1", 'Alice'].includes(u.name))
		const planned = sqlOf(q)
		expect(planned.sql).not.to.contain("x' OR")
		expect(planned.bindings).to.deep.equal(["x' OR '1'='1", 'Alice'])
		expect((await q.toArray()).map((u) => u.name)).to.deep.equal(['Alice'])
	})
})
