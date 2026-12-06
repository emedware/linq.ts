import { expect } from 'chai'
import type { SheetsError } from '../src/errors'
import { GoogleSheetsProvider } from '../src/provider'
import { FakeSheetsTransport } from './fake-transport'

function usersSeed() {
	return {
		spreadsheetId: 'ss1',
		seeds: [
			{
				tableId: 'tbl_users',
				tableName: 'Users',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'name', type: 'TEXT' },
				],
				rows: [
					[1, 'Ada'],
					[2, 'Bob'],
				],
			},
			{
				tableId: 'tbl_depts',
				tableName: 'Departments',
				sheetTitle: 'Sheet1',
				columns: [{ name: 'dept', type: 'TEXT' }],
				rows: [['HR']],
			},
		],
	}
}

describe('sheets discovery', () => {
	it('from() performs zero requests until a terminal runs', async () => {
		const s = usersSeed()
		const t = new FakeSheetsTransport(s.spreadsheetId, s.seeds)
		const provider = new GoogleSheetsProvider({ spreadsheetId: s.spreadsheetId }, t)
		const q = provider.from('Users').where((u: { id: number }) => u.id === 1)
		expect(t.log).to.have.length(0)
		const rows = await q.toArray()
		expect(rows).to.have.length(1)
		expect(t.log.map((e) => e.op)).to.include('getSpreadsheetMetadata')
	})
	it('two tables share one sheet without cross-contamination', async () => {
		const s = usersSeed()
		const t = new FakeSheetsTransport(s.spreadsheetId, s.seeds)
		const provider = new GoogleSheetsProvider({ spreadsheetId: s.spreadsheetId }, t)
		const users = await provider.from<Record<string, unknown>>('Users').toArray()
		const depts = await provider.from<Record<string, unknown>>('Departments').toArray()
		expect(users.every((u) => 'name' in u)).to.equal(true)
		expect(depts.every((d) => 'dept' in d && !('name' in d))).to.equal(true)
	})
	it('missing table rejects with TABLE_NOT_FOUND', async () => {
		const s = usersSeed()
		const t = new FakeSheetsTransport(s.spreadsheetId, s.seeds)
		const provider = new GoogleSheetsProvider({ spreadsheetId: s.spreadsheetId }, t)
		try {
			await provider.from('Nope').toArray()
			expect.fail('should throw')
		} catch (e) {
			expect((e as SheetsError).code).to.equal('TABLE_NOT_FOUND')
		}
	})
	it('blank cells decode as null and invalid numbers raise context', async () => {
		const t = new FakeSheetsTransport('ss1', [
			{
				tableId: 't1',
				tableName: 'Users',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'name', type: 'TEXT' },
				],
				rows: [
					[null, 'Ada'],
					['oops', 'Bob'],
				],
			},
		])
		const provider = new GoogleSheetsProvider({ spreadsheetId: 'ss1' }, t)
		try {
			await provider.from('Users').toArray()
			expect.fail('should throw')
		} catch (e) {
			const err = e as SheetsError
			expect(err.code).to.equal('DECODING')
			expect(err.context.column).to.equal('id')
		}
	})
	it('trailing omitted cells decode as null', async () => {
		const t = new FakeSheetsTransport('ss1', [
			{
				tableId: 't1',
				tableName: 'T',
				columns: [
					{ name: 'a', type: 'TEXT' },
					{ name: 'b', type: 'TEXT' },
				],
				rows: [['x']],
			},
		])
		const provider = new GoogleSheetsProvider({ spreadsheetId: 'ss1' }, t)
		const rows = await provider.from<Record<string, unknown>>('T').toArray()
		expect(rows[0]).to.deep.equal({ a: 'x', b: null })
	})
	it('fresh queries include appended rows (no stale snapshot)', async () => {
		const t = new FakeSheetsTransport('ss1', [
			{ tableId: 't1', tableName: 'Users', columns: [{ name: 'id', type: 'NUMBER' }], rows: [[1]] },
		])
		const provider = new GoogleSheetsProvider(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
			t
		)
		expect(await provider.from('Users').count()).to.equal(1)
		const users = provider.table<{ id: number }>('Users')
		await provider.execute(users, { kind: 'insert', rows: [{ id: 2 }] })
		expect(await provider.from('Users').count()).to.equal(2)
	})
})
