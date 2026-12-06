import { expect } from 'chai'
import { mapTransportError, type SheetsError, withReadBackoff } from '../src/errors'
import { GoogleSheetsProvider } from '../src/provider'
import { FakeSheetsTransport } from './fake-transport'

describe('sheets transport contracts', () => {
	it('no credential coupling: provider config carries no secrets', () => {
		const t = new FakeSheetsTransport('ss1', [])
		const provider = new GoogleSheetsProvider({ spreadsheetId: 'ss1' }, t)
		expect(JSON.stringify(provider)).to.not.match(/secret|token|password/i)
	})
	it('maps quota/auth/network with retryability', () => {
		expect(
			mapTransportError(Object.assign(new Error('q'), { status: 429 }), { operation: 'read' }).code
		).to.equal('QUOTA')
		expect(
			mapTransportError(Object.assign(new Error('denied'), { status: 403 }), { operation: 'read' })
				.code
		).to.equal('AUTH')
		const quota = mapTransportError(Object.assign(new Error('q'), { status: 429 }), {
			operation: 'read',
		})
		expect(quota.retryability).to.equal('safe-retry')
		expect(mapTransportError(new Error('boom'), { operation: 'read' }).retryability).to.equal(
			'no-retry'
		)
	})
	it('read backoff retries safe reads, never uncertain writes', async () => {
		let n = 0
		const v = await withReadBackoff(
			async () => {
				n++
				if (n < 3)
					throw mapTransportError(Object.assign(new Error('q'), { status: 429 }), {
						operation: 'read',
					})
				return 'ok'
			},
			{ baseMs: 1 }
		)
		expect(v).to.equal('ok')
		expect(n).to.equal(3)
	})
	it('uncertain append reports indeterminate without blind retry', async () => {
		const t = new FakeSheetsTransport(
			'ss1',
			[
				{
					tableId: 'u',
					tableName: 'Users',
					columns: [{ name: 'id', type: 'NUMBER' }],
					rows: [[1]],
				},
			],
			{
				failOps: {
					'appendToTable:u': Object.assign(new Error('timeout'), { indeterminate: true }),
				},
			}
		)
		const provider = new GoogleSheetsProvider(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
			t
		)
		await provider.prepareTable('Users')
		const users = provider.table<{ id: number }>('Users')
		try {
			await provider.execute(users, { kind: 'insert', rows: [{ id: 2 }] })
			expect.fail('indeterminate')
		} catch (e) {
			expect((e as SheetsError).code).to.equal('INDETERMINATE')
			expect(t.log.filter((l) => l.op === 'appendToTable')).to.have.length(1)
		}
	})
	it('delete on missing metadata tombstones without reusing identity', async () => {
		const t = new FakeSheetsTransport('ss1', [
			{ tableId: 'u', tableName: 'Users', columns: [{ name: 'id', type: 'NUMBER' }], rows: [[1]] },
		])
		const provider = new GoogleSheetsProvider(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
			t
		)
		await provider.prepareTable('Users')
		const users = provider.table<{ id: number }>('Users')
		await provider.execute(users, { kind: 'delete', match: { id: 1 } })
		expect(await provider.from('Users').count()).to.equal(0)
		await provider.execute(users, { kind: 'insert', rows: [{ id: 2 }] })
		expect(await provider.from('Users').count()).to.equal(1)
	})
	it('missing/duplicate key schemas reject explicitly', async () => {
		const t = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				columns: [{ name: 'id', type: 'NUMBER' }],
				rows: [[1], [1]],
			},
		])
		const provider = new GoogleSheetsProvider(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
			t
		)
		try {
			await provider.prepareTable('Users')
			expect.fail('dupe keys')
		} catch (e) {
			expect((e as SheetsError).code).to.equal('DUPLICATE_KEY')
		}
		const nokeys = new GoogleSheetsProvider({ spreadsheetId: 'ss1' }, t)
		try {
			await nokeys.prepareTable('Users')
			expect.fail('no keys')
		} catch (e) {
			expect((e as SheetsError).code).to.equal('MISSING_KEY')
		}
	})
})
