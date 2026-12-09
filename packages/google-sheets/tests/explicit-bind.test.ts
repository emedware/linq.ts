import { from as fromMem } from '@linq.ts/core/provide'
import { expect } from 'chai'
import { GoogleSheetsStore } from '../src/provider'
import { FakeSheetsTransport } from './fake-transport'

describe('explicit-bind: sheets scope threading (2.3)', () => {
	function makeProvider() {
		const t = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'age', type: 'NUMBER' },
				],
				rows: [
					[1, 30],
					[2, 25],
					[3, 40],
				],
			},
		])
		return new GoogleSheetsStore({ spreadsheetId: 'ss1' }, t)
	}
	it('bind + where returns frozen rows matching mem', async () => {
		const provider = makeProvider()
		let k = 28
		const w = provider.from<{ id: number; age: number }>('Users').bind({ k })
		const q = w.where((u) => u.age > k)
		k = 100
		const rows = await q.toArray()
		expect(rows.map((r) => r.age).sort()).to.deep.equal([30, 40])
		const mem = fromMem([{ age: 30 }, { age: 25 }, { age: 40 }]).bind({ k: 28 })
		expect(rows.map((r) => r.age).sort()).to.deep.equal(
			(await mem.where((u) => u.age > 28).toArray()).map((r) => r.age).sort()
		)
	})
})
