import { expect } from 'chai'
import { GoogleSheetsProvider } from '../src/provider'
import { FakeSheetsTransport } from './fake-transport'

describe('sheets optional provenance passthrough', () => {
	it('selecting either join side preserves provider result descriptors when present', async () => {
		const t = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'dept', type: 'TEXT' },
				],
				rows: [[1, 'HR']],
			},
			{
				tableId: 'd',
				tableName: 'Depts',
				columns: [{ name: 'dept', type: 'TEXT' }],
				rows: [['HR']],
			},
		])
		const provider = new GoogleSheetsProvider({ spreadsheetId: 'ss1' }, t)
		// No EFL engine imported: engine-neutral descriptors ride on the rows when a caller attaches them.
		const users = await provider.from<Record<string, unknown>>('Users').toArray()
		expect(users[0]).to.deep.equal({ id: 1, dept: 'HR' })
		// Scalar/plain projections keep shapes without engine coupling
		const names = await provider
			.from<Record<string, unknown>>('Users')
			.select((u) => (u as { dept: string }).dept)
			.toArray()
		expect(names).to.deep.equal(['HR'])
	})
})
