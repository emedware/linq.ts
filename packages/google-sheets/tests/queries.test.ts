import { expect } from 'chai'
import lq from '../../lq/src/index'
import { GoogleSheetsStore } from '../src/provider'
import { FakeSheetsTransport } from './fake-transport'

function makeProvider() {
	const t = new FakeSheetsTransport('ss1', [
		{
			tableId: 'u',
			tableName: 'Users',
			columns: [
				{ name: 'id', type: 'NUMBER' },
				{ name: 'age', type: 'NUMBER' },
				{ name: 'dept', type: 'TEXT' },
			],
			rows: [
				[1, 30, 'HR'],
				[2, 25, 'IT'],
				[3, 40, 'HR'],
			],
		},
		{
			tableId: 'd',
			tableName: 'Departments',
			columns: [
				{ name: 'dept', type: 'TEXT' },
				{ name: 'floor', type: 'NUMBER' },
			],
			rows: [
				['HR', 1],
				['IT', 2],
			],
		},
	])
	return { t, provider: new GoogleSheetsStore({ spreadsheetId: 'ss1' }, t) }
}

describe('sheets deferred queries', () => {
	it('filter/order/page/count matches memory semantics', async () => {
		const { provider } = makeProvider()
		const rows = await provider
			.from<{ age: number; dept: string }>('Users')
			.where({ dept: 'HR' })
			.orderBy((u) => u.age)
			.select((u) => ({ age: u.age }))
			.toArray()
		expect(rows).to.deep.equal([{ age: 30 }, { age: 40 }])
		expect(
			await provider.from<{ age: number; dept: string }>('Users').where({ dept: 'HR' }).count()
		).to.equal(2)
	})
	it('cross-table join equals memory join', async () => {
		const { provider } = makeProvider()
		const joined = await provider
			.from<{ dept: string; age: number }>('Users')
			.join<{ dept: string; floor: number }, string, { age: number; floor: number }>(
				[
					{ dept: 'HR', floor: 1 },
					{ dept: 'IT', floor: 2 },
				] as never,
				(u) => u.dept,
				(d) => d.dept,
				(u, d) => ({ age: u.age, floor: d!.floor })
			)
			.orderBy((r) => r.age)
			.toArray()
		expect(joined).to.deep.equal([
			{ age: 25, floor: 2 },
			{ age: 30, floor: 1 },
			{ age: 40, floor: 1 },
		])
	})
	it('groupBy + aggregates retain semantics', async () => {
		const { provider } = makeProvider()
		const groups = await provider
			.from<{ dept: string; age: number }>('Users')
			.groupBy(
				(u) => u.dept,
				(k, g) => ({ dept: k, n: g.count() })
			)
			.toArray()
		expect(groups.sort((a, b) => (a.dept < b.dept ? -1 : 1))).to.deep.equal([
			{ dept: 'HR', n: 2 },
			{ dept: 'IT', n: 1 },
		])
		expect(await provider.from<{ age: number }>('Users').sum((u) => u.age)).to.equal(95)
	})
	it('async iteration streams fetched snapshot; early break closes', async () => {
		const { provider } = makeProvider()
		const seen: number[] = []
		for await (const u of provider.from<{ id: number }>('Users').orderBy((u) => u.id)) {
			seen.push(u.id)
			if (seen.length === 2) break
		}
		expect(seen).to.deep.equal([1, 2])
	})
	it('repeat terminals refresh (no input caching across terminals)', async () => {
		const { t, provider } = makeProvider()
		expect(t.log.filter((e) => e.op === 'readGridValues')).to.have.length(0)
		await provider.from('Users').toArray()
		await provider.from('Users').toArray()
		expect(t.log.filter((e) => e.op === 'readGridValues')).to.have.length(2)
	})
	it('shared sequence ops reject explicitly without fetching', async () => {
		const { t, provider } = makeProvider()
		const q = provider.from<{ id: number }>('Users') as unknown as Record<
			string,
			(...a: never[]) => unknown
		>
		for (const op of [
			'append',
			'prepend',
			'skipWhile',
			'takeWhile',
			'skipLast',
			'takeLast',
			'chunk',
			'zip',
		]) {
			expect(q[op], op).to.be.a('function')
			expect(() => q[op](...([] as never[])), op).to.throw(
				`${op}() is not supported on Google Sheets`
			)
		}
		expect(t.log.filter((e) => e.op === 'readGridValues')).to.have.length(0)
	})
})

describe('Sheets HAVING', () => {
	it('filters groups client-side through method and LQ surfaces', async () => {
		const { provider } = makeProvider()
		const users = provider.from<{ dept: string; age: number }>('Users')
		const expected = [{ dept: 'HR', n: 2 }]
		expect(
			await users
				.groupBy(
					(u) => u.dept,
					(key, entries) => ({ dept: key, n: entries.count() }),
					(key, entries) => key === 'HR' && entries.count() > 1
				)
				.toArray()
		).to.deep.equal(expected)
		expect(
			await lq`from u in ${users} group u by u.dept into g where g.count() > 1 select { dept: g.key, n: g.count() }`.toArray()
		).to.deep.equal(expected)
	})
})
