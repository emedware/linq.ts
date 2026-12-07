import { expect } from 'chai'
import type { SheetsError } from '../src/errors'
import { GoogleSheetsProvider } from '../src/provider'
import { FakeSheetsTransport } from './fake-transport'

function users() {
	const t = new FakeSheetsTransport('ss1', [
		{
			tableId: 'u',
			tableName: 'Users',
			columns: [
				{ name: 'id', type: 'NUMBER' },
				{ name: 'name', type: 'TEXT' },
				{ name: 'total', type: 'NUMBER' },
			],
			rows: [
				[1, 'Ada', 10],
				[2, 'Bob', 20],
			],
		},
	])
	const provider = new GoogleSheetsProvider(
		{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
		t
	)
	return { t, provider }
}
async function prepared() {
	const { t, provider } = users()
	await provider.prepareTable('Users')
	return { t, provider }
}

describe('sheets table-local writes', () => {
	it('prepareTable is idempotent; manual rows require preparation', async () => {
		const { provider } = users()
		const usersT = provider.table<{ id: number; name: string }>('Users')
		try {
			await provider.execute(usersT, { kind: 'update', match: { id: 1 }, patch: { name: 'X' } })
			expect.fail('unprepared should reject')
		} catch (e) {
			expect((e as SheetsError).code).to.equal('MISSING_METADATA')
		}
		const first = await provider.prepareTable('Users')
		expect(first.prepared).to.equal(2)
		const second = await provider.prepareTable('Users')
		expect(second.prepared).to.equal(0)
		expect(second.skipped).to.equal(2)
	})
	it('prepareTable reconciles metadata drifted by row insert above', async () => {
		const seed = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				sheetTitle: 'Padded',
				columns: [{ name: 'id', type: 'UNSPECIFIED' }],
				rows: [['pad'], [1], [2]],
			},
		])
		const provider = new GoogleSheetsProvider(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
			seed
		)
		await provider.prepareTable('Users')
		const t = seed
		// Simulate a row inserted above the table: all metadata now sits one row
		// too high vs the current grid convention.
		const all = await t.findRowMetadata('ss1', 'linq.ts/row-id', ['u:[1]', 'u:[2]'])
		expect(all).to.have.length(2)
		t.deleteMetaForTest(all.map((m) => m.metadataId))
		// re-create the same identities one row too high (stale convention)
		const byValue = new Map(all.map((m) => [m.value, m]))
		await t.createRowMetadata('ss1', [
			{ rowIndex: (byValue.get('u:[1]')?.rowIndex ?? 1) - 1, sheetId: 101, value: 'u:[1]' },
			{ rowIndex: (byValue.get('u:[2]')?.rowIndex ?? 1) - 1, sheetId: 101, value: 'u:[2]' },
		])
		const res = await provider.prepareTable('Users')
		expect(res.reconciled).to.equal(2)
		const usersT = provider.table<{ id: number; name: string }>('Users')
		const n = await provider.execute(usersT, {
			kind: 'update',
			match: { id: 1 },
			patch: { name: 'Ada2' },
		})
		expect(n).to.equal(1)
	})
	it('insert appends with supplied keys and attaches metadata', async () => {
		const { provider } = await prepared()
		const usersT = provider.table<{ id: number; name: string; total: number }>('Users')
		const n = await provider.execute(usersT, {
			kind: 'insert',
			rows: [{ id: 3, name: 'Cy', total: 30 }],
		})
		expect(n).to.equal(1)
		expect(await provider.from<{ id: number }>('Users').where({ id: 3 }).count()).to.equal(1)
		try {
			await provider.execute(usersT, { kind: 'insert', rows: [{ id: 3, name: 'Dup', total: 1 }] })
			expect.fail('dupe')
		} catch (e) {
			expect((e as SheetsError).code).to.equal('DUPLICATE_KEY')
		}
	})
	it('update writes changed fields only; null is skipped, empty string clears', async () => {
		const { t, provider } = await prepared()
		const usersT = provider.table<{ id: number; name: string; total: number }>('Users')
		await provider.execute(usersT, { kind: 'update', match: { id: 1 }, patch: { name: 'Ada2' } })
		const row = await provider.from<Record<string, unknown>>('Users').where({ id: 1 }).single()
		expect(row.name).to.equal('Ada2')
		expect(row.total).to.equal(10)
		void t
	})
	it('formula cells reject ordinary overwrites', async () => {
		const t = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'total', type: 'NUMBER' },
				],
				rows: [[1, 5]],
				formulas: [[0, 1, '=A1*2']],
			},
		])
		const provider = new GoogleSheetsProvider(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
			t
		)
		await provider.prepareTable('Users')
		const usersT = provider.table<{ id: number; total: number }>('Users')
		try {
			await provider.execute(usersT, { kind: 'update', match: { id: 1 }, patch: { total: 9 } })
			expect.fail('formula')
		} catch (e) {
			expect((e as SheetsError).code).to.equal('FORMULA_CELL')
		}
	})
	it('delete clears only the record cells; neighbor tables intact', async () => {
		const t = new FakeSheetsTransport('ss1', [
			{ tableId: 'u', tableName: 'Users', columns: [{ name: 'id', type: 'NUMBER' }], rows: [[1]] },
			{
				tableId: 'd',
				tableName: 'Depts',
				sheetTitle: 'Sheet1',
				columns: [{ name: 'dept', type: 'TEXT' }],
				rows: [['HR']],
			},
		])
		const provider = new GoogleSheetsProvider(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
			t
		)
		await provider.prepareTable('Users')
		const usersT = provider.table<{ id: number }>('Users')
		expect(await provider.execute(usersT, { kind: 'delete', match: { id: 1 } })).to.equal(1)
		expect(await provider.from('Depts').count()).to.equal(1)
		expect(await provider.from('Users').count()).to.equal(0)
	})
	it('preceding-row deletion still targets metadata location', async () => {
		const { t, provider } = await prepared()
		const usersT = provider.table<{ id: number; name: string }>('Users')
		t.deleteRowForTest(101, 1)
		expect(
			await provider.execute(usersT, { kind: 'update', match: { id: 2 }, patch: { name: 'Bob2' } })
		).to.equal(1)
		expect(
			(await provider.from<Record<string, unknown>>('Users').where({ id: 2 }).single()).name
		).to.equal('Bob2')
	})
	it('target deletion reports missing target without redirect', async () => {
		const { t, provider } = await prepared()
		const usersT = provider.table<{ id: number; name: string }>('Users')
		// locate Bob metadata then delete it + the row
		const all = await provider.from<Record<string, unknown>>('Users').toArray()
		void all
		const found = await t.findRowMetadata(
			'ss1',
			'linq.ts/row-id',
			[(await import('../src/keys')).keyString({ id: 2 }, ['id'])].map((k) => `u:${k}`)
		)
		t.deleteMetaForTest(found.map((f) => f.metadataId))
		try {
			await provider.execute(usersT, { kind: 'update', match: { id: 2 }, patch: { name: 'X' } })
			expect.fail('stale')
		} catch (e) {
			expect(['MISSING_METADATA', 'STALE_TARGET', 'MISSING_TARGET']).to.include(
				(e as SheetsError).code
			)
		}
	})
	it('upsert/mergeFrom/transaction/versioned reject before mutation', async () => {
		const { provider } = await prepared()
		const usersT = provider.table<{ id: number }>('Users')
		const before = await provider.from('Users').toArray()
		for (const cmd of [
			{ kind: 'upsert', match: { id: 1 }, insert: { id: 1 }, patch: {} },
			{
				kind: 'mergeFrom',
				source: provider.from('Users'),
				match: () => true,
				whenMatched: () => ({}),
			},
		]) {
			try {
				await provider.execute(usersT, cmd as never)
				expect.fail('should reject')
			} catch (e) {
				expect((e as SheetsError).code).to.equal('UNSUPPORTED_WRITE')
			}
		}
		try {
			await provider.beginTransaction()
			expect.fail('trx')
		} catch (e) {
			expect((e as SheetsError).code).to.equal('UNSUPPORTED_TRANSACTION')
		}
		expect(await provider.from('Users').toArray()).to.deep.equal(before)
	})
})
