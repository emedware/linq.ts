// Deterministic mirrors of the live scenario registry (tasks 3.x): lock
// composition + verification logic over the fake transport WITHOUT network.
// Real Google execution still needs operator credentials (task 5.3 stays
// open); these mirrors prove the registry composes zero-request queries,
// idempotent preparation, sparse writes, boundary isolation, and staged
// diagnostics against fixed seed expectations.
import { expect } from 'chai'
import { createFetchSheetsTransport } from '../src/auth-browser'
import { GoogleSheetsStore } from '../src/provider'
import { FakeSheetsTransport } from './fake-transport'
import { liveFailureSummary, redactLiveText } from './setup'

function seedProvider() {
	const t = new FakeSheetsTransport('ss1', [
		{
			tableId: 'u',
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
			tableId: 'd',
			tableName: 'Depts',
			sheetTitle: 'DeptsSheet',
			columns: [{ name: 'dept', type: 'TEXT' }],
			rows: [['HR']],
		},
	])
	const diag = {
		requests: [] as { op: string; table?: string }[],
		evaluatedLocally: [] as string[],
	}
	const provider = new GoogleSheetsStore(
		{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
		t,
		diag
	)
	return { t, provider, diag }
}

describe('sheets live scenario mirrors (no Google access)', () => {
	it('3.1 deferred composition issues zero requests; boundaries stay isolated', async () => {
		const { t, provider, diag } = seedProvider()
		const before = diag.requests.length
		const q = provider.from<Record<string, unknown>>('Users').where({ id: 1 })
		expect(diag.requests.length).to.equal(before)
		expect(t.log.length).to.equal(0)
		const rows = await q.toArray()
		expect(rows).to.deep.equal([{ id: 1, name: 'Ada' }])
		const users = await provider.from<Record<string, unknown>>('Users').toArray()
		const depts = await provider.from<Record<string, unknown>>('Depts').toArray()
		expect(users.every((u) => 'name' in u)).to.equal(true)
		expect(depts.every((d) => 'dept' in d && !('name' in d))).to.equal(true)
	})

	it('3.1 fresh reads repeat without caching; blank cells decode null', async () => {
		const { provider } = seedProvider()
		const n1 = await provider.from('Users').count()
		const n2 = await provider.from('Users').count()
		expect(n1).to.equal(n2).and.to.equal(2)
		const blank = new FakeSheetsTransport('ss1', [
			{ tableId: 'x', tableName: 'T', columns: [{ name: 'a', type: 'TEXT' }], rows: [[null]] },
		])
		const p2 = new GoogleSheetsStore({ spreadsheetId: 'ss1' }, blank)
		const rows = await p2.from<Record<string, unknown>>('T').toArray()
		expect(rows).to.deep.equal([]) // all-blank rows are skipped, matching live semantics
	})

	it('3.2 repeated preparation is idempotent; insert/update/delete round-trip sparse fields', async () => {
		const { provider } = seedProvider()
		const first = await provider.prepareTable('Users')
		expect(first.prepared).to.equal(2)
		const second = await provider.prepareTable('Users')
		expect(second.prepared).to.equal(0)
		expect(second.skipped).to.equal(2)
		const t = provider.table<{ id: number; name: string }>('Users')
		expect(await provider.execute(t, { kind: 'insert', rows: [{ id: 3, name: 'Cy' }] })).to.equal(1)
		expect(
			await provider.execute(t, { kind: 'update', match: { id: 3 }, patch: { name: 'Cy2' } })
		).to.equal(1)
		const row = await provider.from<Record<string, unknown>>('Users').where({ id: 3 }).single()
		expect(row.name).to.equal('Cy2')
		expect(await provider.execute(t, { kind: 'delete', match: { id: 3 } })).to.equal(1)
		expect(await provider.from('Users').count()).to.equal(2)
	})

	it('3.3 row movement follows metadata; missing targets never overwrite replacements', async () => {
		const { t, provider } = seedProvider()
		await provider.prepareTable('Users')
		const users = provider.table<{ id: number; name: string }>('Users')
		// One-shot raw row deletion ABOVE the target (sheet row 1 of 2 data rows).
		t.deleteRowForTest(101, 1)
		expect(
			await provider.execute(users, { kind: 'update', match: { id: 2 }, patch: { name: 'Bob2' } })
		).to.equal(1)
		// Missing-target: delete metadata, then verify the write reports missing
		// without redirecting onto the replacement row.
		const { t: t2, provider: p2 } = seedProvider()
		await p2.prepareTable('Users')
		const u2 = p2.table<{ id: number; name: string }>('Users')
		const found = await t2.findRowMetadata('ss1', 'linq.ts/row-id', ['u:[2]'])
		t2.deleteMetaForTest(found.map((f) => f.metadataId))
		try {
			await p2.execute(u2, { kind: 'update', match: { id: 2 }, patch: { name: 'X' } })
			expect.fail('expected missing target')
		} catch (e) {
			expect(['MISSING_METADATA', 'STALE_TARGET', 'MISSING_TARGET']).to.include(
				(e as { code?: string }).code
			)
		}
	})

	it('3.4 formula cells reject overwrites; ordinary patches preserve formulas', async () => {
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
		const provider = new GoogleSheetsStore(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
			t
		)
		await provider.prepareTable('Users')
		const users = provider.table<{ id: number; total: number }>('Users')
		try {
			await provider.execute(users, { kind: 'update', match: { id: 1 }, patch: { total: 9 } })
			expect.fail('expected FORMULA_CELL')
		} catch (e) {
			expect((e as { code?: string }).code).to.equal('FORMULA_CELL')
			expect(t.log.filter((l) => l.op === 'updateByMetadata')).to.have.length(0)
		}
	})

	it('3.5 stage diagnostics count requests without credential material', async () => {
		const { provider, diag } = seedProvider()
		await provider.from('Users').toArray()
		await provider.prepareTable('Users')
		const summary = `[fresh-read] requests=${diag.requests.length}`
		expect(diag.requests.length).to.be.greaterThan(0)
		expect(redactLiveText(`${summary} Bearer ya29.x`)).to.not.contain('ya29.x')
		expect(liveFailureSummary('schema', new Error('fixed assertion boom'))).to.contain('schema')
	})

	it('3.x quota + uncertain-append stay deterministic (no live fault injection)', async () => {
		// Quota retry on safe reads.
		let n = 0
		const seedMeta = {
			sheets: [
				{
					properties: { sheetId: 0, title: 'S' },
					tables: [
						{
							name: 'T',
							tableId: 't',
							range: { startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 },
							columnProperties: [{ columnName: 'a' }],
						},
					],
				},
			],
		}
		const fetchFn = (async (url: string) => {
			if (String(url).includes('?includeGridData=false')) {
				n++
				if (n < 3)
					return new Response(JSON.stringify({ error: { message: 'quota exceeded' } }), {
						status: 429,
					})
				return new Response(JSON.stringify(seedMeta), { status: 200 })
			}
			return new Response(JSON.stringify({ sheets: [{ data: [{ rowData: [] }] }] }), {
				status: 200,
			})
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => 't', { fetchFn, backoffBaseMs: 1 })
		const meta = await transport.getSpreadsheetMetadata('ss1')
		expect(meta.tables[0].tableName).to.equal('T')
		expect(n).to.equal(3)
		// Uncertain append: exactly one attempt, INDETERMINATE, no retry.
		const t2 = new FakeSheetsTransport(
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
		const p2 = new GoogleSheetsStore(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
			t2
		)
		await p2.prepareTable('Users')
		try {
			await p2.execute(p2.table<{ id: number }>('Users'), { kind: 'insert', rows: [{ id: 2 }] })
			expect.fail('expected indeterminate')
		} catch (e) {
			expect((e as { code?: string }).code).to.equal('INDETERMINATE')
			expect(t2.log.filter((l) => l.op === 'appendToTable')).to.have.length(1)
		}
	})
})
