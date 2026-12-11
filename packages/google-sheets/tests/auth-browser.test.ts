// Fetch-transport contract: Bearer auth, AUTH/QUOTA mapping, token safety.
import { expect } from 'chai'
import { createFetchSheetsTransport } from '../src/auth-browser'
import { GoogleSheetsStore } from '../src/provider'

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	})
}

const seedMeta = {
	// Real v4 shape: { name, tableId, range, columnProperties: [{ columnIndex, columnName, columnType }] }
	sheets: [
		{
			properties: { sheetId: 101, title: 'Sheet1' },
			tables: [
				{
					name: 'Users',
					tableId: 'tbl_users',
					range: {
						sheetId: 101,
						startRowIndex: 0,
						endRowIndex: 3,
						startColumnIndex: 0,
						endColumnIndex: 2,
					},
					columnProperties: [
						{ columnIndex: 0, columnName: 'id', columnType: 'NUMBER' },
						{ columnIndex: 1, columnName: 'name', columnType: 'TEXT' },
					],
				},
			],
		},
	],
}

describe('fetch sheets transport (browser entry)', () => {
	it('readByMetadata reads the addressed row per id (no positional join)', async () => {
		// Per-id getByDataFilter returns exactly the addressed row (sheet row 5).
		const grid = {
			matchedDeveloperMetadata: [
				{
					developerMetadata: {
						metadataId: 1509997103,
						location: {
							dimensionRange: { sheetId: 0, dimension: 'ROWS', startIndex: 4, endIndex: 5 },
						},
					},
				},
			],
			sheets: [
				{
					data: [
						{
							startRow: 4,
							rowData: [
								{
									values: [
										{ effectiveValue: null },
										{ effectiveValue: { numberValue: 1 } },
										{ effectiveValue: { stringValue: 'nunu' } },
									],
								},
							],
						},
					],
				},
			],
		}
		const fetchFn = (async () => jsonResponse(grid)) as typeof fetch
		const transport = createFetchSheetsTransport(() => 't', { fetchFn, backoffBaseMs: 1 })
		const res = await transport.readByMetadata('ss1', [1509997103])
		expect(res.rows).to.have.length(1)
		expect(res.rows[0].rowIndex).to.equal(5)
		expect(res.rows[0].cells[1]?.effectiveValue).to.equal(1)
		expect(res.rows[0].cells[2]?.effectiveValue).to.equal('nunu')
	})

	it('prepares and mutates the same physical rows in an offset table', async () => {
		const meta = structuredClone(seedMeta)
		meta.sheets[0].tables[0].range = {
			sheetId: 101,
			startRowIndex: 2,
			endRowIndex: 5,
			startColumnIndex: 1,
			endColumnIndex: 3,
		}
		const physical: unknown[][] = [
			[],
			[],
			['neighbor', 'id', 'name'],
			['keep', 1, 'Ada'],
			['keep', 3, 'Bob'],
			['outside', 9, 'Other'],
		]
		const entries: {
			metadataId: number
			metadataValue: string
			location: { dimensionRange: { sheetId: number; startIndex: number; endIndex: number } }
		}[] = []
		const fetchFn = (async (url: string, init?: RequestInit) => {
			const body = init?.body ? JSON.parse(String(init.body)) : null
			if (String(url).includes('includeGridData=false')) return jsonResponse(meta)
			if (String(url).includes('/developerMetadata:search')) {
				const values = body.dataFilters.map((f: any) => f.developerMetadataLookup.metadataValue)
				return jsonResponse({
					matchedDeveloperMetadata: entries
						.filter((e) => values.includes(e.metadataValue))
						.map((developerMetadata) => ({ developerMetadata })),
				})
			}
			if (String(url).endsWith(':batchUpdate')) {
				return jsonResponse({
					replies: body.requests.map((r: any) => {
						const e = {
							...r.createDeveloperMetadata.developerMetadata,
							metadataId: entries.length + 1,
						}
						entries.push(e)
						return { createDeveloperMetadata: { developerMetadata: e } }
					}),
				})
			}
			if (String(url).includes('values:batchUpdateByDataFilter')) {
				for (const d of body.data) {
					const e = entries.find(
						(e) => e.metadataId === d.dataFilter.developerMetadataLookup.metadataId
					)!
					// Row metadata selects the full sheet row, starting at column A.
					expect(d.majorDimension).to.equal('ROWS')
					expect(d.values).to.have.length(1)
					expect(d.values[0].length).to.be.at.most(26)
					const colOffset = 0
					d.values[0].forEach((v: unknown, i: number) => {
						if (v !== null) physical[e.location.dimensionRange.startIndex][colOffset + i] = v
					})
				}
				return jsonResponse({ totalUpdatedRows: 1 })
			}
			if (String(url).endsWith(':getByDataFilter')) {
				const f = body.dataFilters[0]
				const e = entries.find((e) => e.metadataId === f.developerMetadataLookup?.metadataId)
				const range = f.gridRange ?? e!.location.dimensionRange
				const start = range.startRowIndex ?? range.startIndex
				const end = range.endRowIndex ?? range.endIndex
				const col = f.gridRange?.startColumnIndex ?? 0
				return jsonResponse({
					sheets: [
						{
							data: [
								{
									startRow: start,
									startColumn: col,
									rowData: physical.slice(start, end).map((row) => ({
										values: row.slice(col, f.gridRange?.endColumnIndex).map((v) => ({
											effectiveValue:
												typeof v === 'number' ? { numberValue: v } : { stringValue: v },
										})),
									})),
								},
							],
						},
					],
				})
			}
			throw new Error(`Unexpected request: ${url}`)
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => 't', { fetchFn })
		const provider = new GoogleSheetsStore(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
			transport
		)
		expect(await provider.from('Users').toArray()).to.deep.equal([
			{ id: 1, name: 'Ada' },
			{ id: 3, name: 'Bob' },
		])
		await provider.prepareTable('Users')
		expect(entries.map((e) => e.location.dimensionRange.startIndex)).to.deep.equal([3, 4])
		const table = provider.table<{ id: number; name: string }>('Users')
		await provider.execute(table, { kind: 'update', match: { id: 3 }, patch: { name: 'Updated' } })
		expect(physical[4]).to.deep.equal(['keep', 3, 'Updated'])
		await provider.execute(table, { kind: 'delete', match: { id: 1 } })
		expect(physical[3]).to.deep.equal(['keep', '', ''])
		expect(physical[5]).to.deep.equal(['outside', 9, 'Other'])
	})

	it('numeric strings decode as numbers for key stability', async () => {
		const seed = {
			sheets: [
				{
					properties: { sheetId: 0, title: 'Sheet1' },
					tables: [
						{
							tableId: 't1',
							name: 'Users',
							range: {
								sheetId: 0,
								startRowIndex: 0,
								endRowIndex: 2,
								startColumnIndex: 0,
								endColumnIndex: 1,
							},
							columnProperties: [{ columnIndex: 0, columnName: 'id' }],
						},
					],
				},
			],
		}
		const grid = {
			sheets: [
				{
					data: [
						{
							rowData: [
								{ values: [{ effectiveValue: { stringValue: '3' }, formattedValue: '3' }] },
							],
						},
					],
				},
			],
		}
		const fetchFn = (async (url: string) =>
			String(url).includes(':getByDataFilter')
				? jsonResponse(grid)
				: jsonResponse(seed)) as typeof fetch
		const transport = createFetchSheetsTransport(() => 't', { fetchFn, backoffBaseMs: 1 })
		const meta = await transport.getSpreadsheetMetadata('ss1')
		expect(meta.tables[0].columns.map((c) => c.columnName)).to.deep.equal(['id'])
		// UNSPECIFIED column, numeric string cell -> decoded as number via provider
		const provider = new GoogleSheetsStore(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
			transport
		)
		const rows = await provider.from<{ id: unknown }>('Users').toArray()
		expect(rows).to.deep.equal([{ id: 3 }])
	})

	it('recovers columns from the header row when columnProperties is absent', async () => {
		const noCols = {
			sheets: [
				{
					properties: { sheetId: 0, title: 'Sheet1' },
					tables: [
						{
							tableId: '179577017',
							name: 'Users',
							range: { startRowIndex: 2, endRowIndex: 4, startColumnIndex: 1, endColumnIndex: 3 },
						},
					],
				},
			],
		}
		const fetchFn = (async (url: string) => {
			if (String(url).includes('/values/')) return jsonResponse({ values: [['id', 'name']] })
			return jsonResponse(noCols)
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => 't', { fetchFn, backoffBaseMs: 1 })
		const meta = await transport.getSpreadsheetMetadata('ss1')
		expect(meta.tables[0].columns.map((c) => c.columnName)).to.deep.equal(['id', 'name'])
		expect(meta.tables[0].gridRange.startRowIndex).to.equal(3)
	})

	it('parses live v4 tables (sparse columnIndex, range without sheetId)', async () => {
		const live = {
			sheets: [
				{
					properties: { sheetId: 0, title: 'Sheet1' },
					tables: [
						{
							tableId: '408704918',
							name: 'Users',
							range: {
								startRowIndex: 0,
								endRowIndex: 1000,
								startColumnIndex: 1,
								endColumnIndex: 3,
							},
							columnProperties: [{ columnName: 'id' }, { columnIndex: 1, columnName: 'name' }],
						},
					],
				},
			],
		}
		const fetchFn = (async () => jsonResponse(live)) as typeof fetch
		const transport = createFetchSheetsTransport(() => 't', { fetchFn, backoffBaseMs: 1 })
		const meta = await transport.getSpreadsheetMetadata('ss1')
		expect(meta.tables).to.have.length(1)
		expect(meta.tables[0].tableName).to.equal('Users')
		expect(meta.tables[0].columns.map((c) => c.columnName)).to.deep.equal(['id', 'name'])
		expect(meta.tables[0].sheetId).to.equal(0)
		// Header row excluded: data starts at 0-based index 1
		expect(meta.tables[0].gridRange.startRowIndex).to.equal(1)
		expect(meta.tables[0].gridRange.startColumnIndex).to.equal(1)
	})

	it('sends Bearer token and surfaces rows through the provider', async () => {
		const seen: { auth: string | null; url: string }[] = []
		const fetchFn = (async (url: string, init?: RequestInit) => {
			const headers = new Headers(init?.headers)
			seen.push({ auth: headers.get('Authorization'), url: String(url) })
			if (String(url).includes('includeGridData=false')) return jsonResponse(seedMeta)
			return jsonResponse({
				sheets: [
					{
						data: [
							{
								rowData: [
									{
										values: [
											{ effectiveValue: { numberValue: 1 }, formattedValue: '1' },
											{ effectiveValue: { stringValue: 'Ada' }, formattedValue: 'Ada' },
										],
									},
								],
							},
						],
					},
				],
			})
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => Promise.resolve('tok-123'), {
			fetchFn,
			backoffBaseMs: 1,
		})
		const provider = new GoogleSheetsStore(
			{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }] },
			transport
		)
		const rows = await provider.from<{ id: number; name: string }>('Users').toArray()
		expect(rows).to.deep.equal([{ id: 1, name: 'Ada' }])
		expect(seen.length).to.be.greaterThan(0)
		for (const s of seen) expect(s.auth).to.equal('Bearer tok-123')
	})

	it('maps 401 to AUTH/no-retry without token leakage', async () => {
		const fetchFn = (async () =>
			jsonResponse({ error: { message: 'Unauthorized' } }, 401)) as typeof fetch
		const transport = createFetchSheetsTransport(() => Promise.resolve('secret-tok'), {
			fetchFn,
			backoffBaseMs: 1,
		})
		const provider = new GoogleSheetsStore({ spreadsheetId: 'ss1' }, transport)
		try {
			await provider.from('Users').toArray()
			expect.fail('expected AUTH')
		} catch (e: any) {
			expect(e.code).to.equal('AUTH')
			expect(e.retryability).to.equal('no-retry')
			expect(String(e.message)).to.not.contain('secret-tok')
		}
	})

	it('retries quota failures on safe reads', async () => {
		let n = 0
		const fetchFn = (async (url: string) => {
			if (String(url).includes('?includeGridData=false')) {
				n++
				if (n < 3) return jsonResponse({ error: { message: 'quota exceeded' } }, 429)
				return jsonResponse(seedMeta)
			}
			return jsonResponse({ sheets: [{ data: [{ rowData: [] }] }] })
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => 't', { fetchFn, backoffBaseMs: 1 })
		const meta = await transport.getSpreadsheetMetadata('ss1')
		expect(meta.tables[0].tableName).to.equal('Users')
		expect(n).to.equal(3)
	})

	it('table appends carry the owning sheetId alongside tableId', async () => {
		let seen: unknown = null
		const fetchFn = (async (url: string, init?: RequestInit) => {
			if (String(url).endsWith(':batchUpdate')) {
				seen = JSON.parse(String(init?.body))
				return jsonResponse({ replies: [{}] })
			}
			throw new Error(`Unexpected request: ${url}`)
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => 't', { fetchFn, backoffBaseMs: 1 })
		await transport.appendToTable('ss1', 'tbl123', [1, 'Bo'], 101)
		const req = (seen as { requests: { appendCells: { sheetId?: number; tableId?: string } }[] })
			.requests[0]
		expect(req.appendCells.tableId).to.equal('tbl123')
		expect(req.appendCells.sheetId).to.equal(101)
	})

	it('reports append network loss as INDETERMINATE (no blind retry)', async () => {
		const fetchFn = (async (url: string) => {
			if (String(url).includes('includeGridData=false')) return jsonResponse(seedMeta)
			if (String(url).endsWith(':getByDataFilter'))
				return jsonResponse({ sheets: [{ data: [{ rowData: [] }] }] })
			throw new Error('socket hang up')
		}) as typeof fetch
		const transport = createFetchSheetsTransport(() => 't', { fetchFn, backoffBaseMs: 1 })
		try {
			await transport.appendToTable('ss1', 'tbl_users', [1, 'Bo'])
			expect.fail('expected indeterminate')
		} catch (e: any) {
			expect(e.code).to.equal('INDETERMINATE')
			expect(String(e.message)).to.not.contain('tok')
		}
	})
})
