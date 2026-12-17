// Fake transport: in-memory SheetsTransport for unit tests (part 1: seeds + reads).
import { SheetsError } from '../src/errors'
import type {
	SheetsCell,
	SheetsGridRange,
	SheetsRowMetadata,
	SheetsSpreadsheetMetadata,
	SheetsTableMeta,
	SheetsTransport,
} from '../src/types'

export interface FakeTableSeed {
	tableId: string
	tableName: string
	sheetTitle?: string
	columns: { name: string; type: string }[]
	rows: unknown[][]
	hasFooter?: boolean
	errors?: [number, number, string][]
	formulas?: [number, number, string][]
}
export interface FakeOptions {
	failGetMetadata?: Error
	failOps?: Record<string, Error>
}
interface Row {
	cells: SheetsCell[]
	meta: { key: string; value: string; id: number }[]
}
interface Sheet {
	sheetId: number
	title: string
	rows: Row[]
}

export class FakeSheetsTransport implements SheetsTransport {
	private sheets = new Map<number, Sheet>()
	private tables: SheetsTableMeta[] = []
	private counts = new Map<string, number>()
	private seq = 1000
	private quota = 0
	log: { op: string; table?: string }[] = []
	constructor(
		readonly spreadsheetId: string,
		seeds: FakeTableSeed[],
		private opts: FakeOptions = {}
	) {
		let nextSheet = 101
		const byTitle = new Map<string, number>()
		for (const seed of seeds) {
			const title = seed.sheetTitle ?? 'Sheet1'
			let sid = byTitle.get(title)
			if (sid === undefined) {
				sid = nextSheet++
				byTitle.set(title, sid)
				this.sheets.set(sid, { sheetId: sid, title, rows: [] })
			}
			const sheet = this.sheets.get(sid)!
			const baseRow = sheet.rows.length + 1
			const cols = seed.columns.map((c) => ({
				columnName: c.name,
				columnType: c.type as SheetsTableMeta['columns'][number]['columnType'],
			}))
			this.tables.push({
				tableId: seed.tableId,
				tableName: seed.tableName,
				sheetId: sid,
				sheetTitle: title,
				columns: cols,
				gridRange: {
					sheetId: sid,
					startRowIndex: baseRow - 1,
					endRowIndex: baseRow - 1 + seed.rows.length,
					startColumnIndex: 0,
					endColumnIndex: cols.length,
				},
				hasFooter: seed.hasFooter ?? false,
			})
			this.counts.set(seed.tableId, seed.rows.length)
			for (const vals of seed.rows) {
				sheet.rows.push({
					cells: cols.map((_, i) => {
						const v = vals[i] ?? null
						return { effectiveValue: v, formattedValue: v == null ? null : String(v) }
					}),
					meta: [],
				})
			}
			for (const [r, c, msg] of seed.errors ?? []) {
				const row = sheet.rows[baseRow - 1 + r]
				if (row?.cells[c]) row.cells[c] = { effectiveValue: null, error: msg }
			}
			for (const [r, c, f] of seed.formulas ?? []) {
				const row = sheet.rows[baseRow - 1 + r]
				if (row?.cells[c]) row.cells[c] = { ...row.cells[c], formula: f }
			}
		}
	}
	moveRowForTest(sheetId: number, fromRow: number, delta: number): void {
		const sh = this.sheets.get(sheetId)
		if (!sh) return
		const [row] = sh.rows.splice(fromRow - 1, 1)
		if (!row) return
		sh.rows.splice(Math.max(0, fromRow - 1 + delta), 0, row)
		this.refresh()
	}
	deleteRowForTest(sheetId: number, rowIndex: number): void {
		const sh = this.sheets.get(sheetId)
		if (!sh) return
		sh.rows.splice(rowIndex - 1, 1)
		this.refresh()
	}
	deleteMetaForTest(ids: readonly number[]): void {
		for (const sh of this.sheets.values())
			for (const r of sh.rows) r.meta = r.meta.filter((m) => !ids.includes(m.id))
	}
	private refresh(): void {
		const cursor = new Map<number, number>()
		for (const t of this.tables) {
			const sh = this.sheets.get(t.sheetId)
			const used = cursor.get(t.sheetId) ?? 0
			const total = sh?.rows.length ?? 0
			const count = Math.min(this.counts.get(t.tableId) ?? total - used, Math.max(0, total - used))
			t.gridRange = { ...t.gridRange, startRowIndex: used, endRowIndex: used + count }
			cursor.set(t.sheetId, used + count)
		}
	}
	private fail(op: string): Error | null {
		return this.opts.failOps?.[op] ?? null
	}
	async getSpreadsheetMetadata(id: string): Promise<SheetsSpreadsheetMetadata> {
		this.log.push({ op: 'getSpreadsheetMetadata' })
		if (this.opts.failGetMetadata) throw this.opts.failGetMetadata
		if (id !== this.spreadsheetId)
			throw new SheetsError('TABLE_NOT_FOUND', `Unknown spreadsheet '${id}'.`, {
				spreadsheetId: id,
				operation: 'getSpreadsheetMetadata',
			})
		return {
			tables: this.tables.map((t) => ({
				...t,
				columns: [...t.columns],
				gridRange: { ...t.gridRange },
			})),
		}
	}
	async readGridValues(id: string, range: SheetsGridRange): Promise<{ values: SheetsCell[][] }> {
		this.log.push({ op: 'readGridValues' })
		const f = this.fail('readGridValues')
		if (f) throw f
		void id
		const sh = this.sheets.get(range.sheetId)
		const w = range.endColumnIndex - range.startColumnIndex
		const out: SheetsCell[][] = []
		for (let r = range.startRowIndex; r < range.endRowIndex; r++) {
			const row = sh?.rows[r] ?? null
			const cells: SheetsCell[] = []
			for (let c = 0; c < w; c++) {
				const cell = row?.cells[range.startColumnIndex + c]
				cells.push(cell ? { ...cell } : { effectiveValue: null, formattedValue: null })
			}
			out.push(cells)
		}
		return { values: out }
	}
	async readByMetadata(
		id: string,
		mids: readonly number[]
	): Promise<{ rows: { metadataId: number; cells: SheetsCell[]; rowIndex: number }[] }> {
		this.log.push({ op: 'readByMetadata' })
		const f = this.fail('readByMetadata')
		if (f) throw f
		void id
		const want = new Set(mids)
		const rows: { metadataId: number; cells: SheetsCell[]; rowIndex: number }[] = []
		for (const sh of this.sheets.values())
			sh.rows.forEach((row, idx) => {
				for (const m of row.meta)
					if (want.has(m.id))
						rows.push({
							metadataId: m.id,
							cells: row.cells.map((c) => ({ ...c })),
							rowIndex: idx + 1,
						})
			})
		return { rows }
	}
	async updateByMetadata(
		id: string,
		updates: { metadataId: number; values: (unknown | null)[] }[]
	): Promise<{ updated: number }> {
		this.log.push({ op: 'updateByMetadata' })
		const f = this.fail('updateByMetadata')
		if (f) throw f
		void id
		let updated = 0
		for (const u of updates) {
			const loc = this.locate(u.metadataId)
			if (!loc)
				throw new SheetsError(
					'MISSING_TARGET',
					`Row metadata ${u.metadataId} no longer addresses a row.`,
					{ operation: 'updateByMetadata' }
				)
			u.values.forEach((v, i) => {
				if (v === null) return
				if (v === '') {
					loc.row.cells[i] = { effectiveValue: '', formattedValue: '' }
					return
				}
				loc.row.cells[i] = { ...loc.row.cells[i], effectiveValue: v, formattedValue: String(v) }
			})
			updated++
		}
		return { updated }
	}
	async appendToTable(
		id: string,
		tableId: string,
		values: (unknown | null)[],
		_sheetId?: number
	): Promise<{ appendedRowIndex: number | null }> {
		this.log.push({ op: 'appendToTable', table: tableId })
		const f = this.fail(`appendToTable:${tableId}`) ?? this.fail('appendToTable')
		if (f) throw f
		void id
		const meta = this.tables.find((t) => t.tableId === tableId)
		if (!meta)
			throw new SheetsError('TABLE_NOT_FOUND', `Unknown table id '${tableId}'.`, {
				operation: 'appendToTable',
			})
		const sh = this.sheets.get(meta.sheetId)!
		sh.rows.push({
			cells: meta.columns.map((_, i) => {
				const v = values[i] ?? null
				return v === ''
					? { effectiveValue: '', formattedValue: '' }
					: { effectiveValue: v, formattedValue: v == null ? null : String(v) }
			}),
			meta: [],
		})
		this.counts.set(tableId, (this.counts.get(tableId) ?? 0) + 1)
		this.refresh()
		return { appendedRowIndex: sh.rows.length }
	}
	async createRowMetadata(
		id: string,
		entries: { rowIndex: number; sheetId: number; value: string }[]
	): Promise<{ ids: number[] }> {
		this.log.push({ op: 'createRowMetadata' })
		const f = this.fail('createRowMetadata')
		if (f) throw f
		void id
		this.quota += entries.length
		if (this.quota > 10000)
			throw new SheetsError(
				'RESOURCE_LIMIT',
				'Developer metadata quota exhausted; clean stale entries.',
				{ operation: 'createRowMetadata' }
			)
		const ids: number[] = []
		for (const e of entries) {
			const row = this.sheets.get(e.sheetId)?.rows[e.rowIndex - 1]
			if (!row) continue
			const nid = this.seq++
			row.meta.push({ key: 'linq.ts/row-id', value: e.value, id: nid })
			ids.push(nid)
		}
		return { ids }
	}
	async deleteRowMetadata(id: string, mids: readonly number[]): Promise<void> {
		this.log.push({ op: 'deleteRowMetadata' })
		void id
		this.deleteMetaForTest(mids)
	}
	async findRowMetadata(
		id: string,
		key: string,
		values: readonly string[]
	): Promise<SheetsRowMetadata[]> {
		this.log.push({ op: 'findRowMetadata' })
		void id
		const want = new Set(values)
		const out: SheetsRowMetadata[] = []
		for (const sh of this.sheets.values())
			sh.rows.forEach((row, idx) => {
				for (const m of row.meta)
					if (m.key === key && want.has(m.value))
						out.push({
							metadataId: m.id,
							key,
							value: m.value,
							rowIndex: idx + 1,
							sheetId: sh.sheetId,
						})
			})
		return out
	}

	applyNativeBatchForTest(requests: FakeNativeRequest[]): void {
		this.log.push({ op: 'batchUpdate' })
		for (const req of requests) {
			if (req.updateCells) {
				const r = req.updateCells.range
				if (!this.sheets.has(r.sheetId))
					throw new Error(`batchUpdate: unknown sheetId ${r.sheetId}`)
				for (const row of req.updateCells.rows ?? [])
					for (const cell of row.values ?? []) {
						const ue = (cell as { userEnteredValue?: { errorValue?: unknown } }).userEnteredValue
						if (ue?.errorValue !== undefined) throw new Error('batchUpdate: invalid cell value')
					}
			} else if (req.appendCells) {
				const sid =
					req.appendCells.sheetId ??
					this.tables.find((t) => t.tableId === req.appendCells?.tableId)?.sheetId
				if (sid === undefined || !this.sheets.has(sid))
					throw new Error(`batchUpdate: appendCells unknown sheet ${String(sid)}`)
				for (const row of req.appendCells.rows ?? [])
					for (const cell of row.values ?? []) {
						const ue = (cell as { userEnteredValue?: { errorValue?: unknown } }).userEnteredValue
						if (ue?.errorValue !== undefined) throw new Error('batchUpdate: invalid cell value')
					}
			} else if (req.deleteDimension) {
				const r = req.deleteDimension.range
				if (!this.sheets.has(r.sheetId))
					throw new Error(`batchUpdate: deleteDimension unknown sheetId ${r.sheetId}`)
				if (
					!Number.isInteger(r.startIndex) ||
					!Number.isInteger(r.endIndex) ||
					r.startIndex < 0 ||
					r.endIndex <= r.startIndex
				)
					throw new Error(
						`batchUpdate: deleteDimension invalid range ${r.startIndex}..${r.endIndex}`
					)
			} else if (req.deleteDeveloperMetadata) {
				for (const f of req.deleteDeveloperMetadata.dataFilters ?? []) {
					if (typeof f.developerMetadataLookup?.metadataId !== 'number')
						throw new Error('batchUpdate: deleteDeveloperMetadata needs metadataId')
				}
			} else if (req.createDeveloperMetadata) {
				const loc = req.createDeveloperMetadata.developerMetadata.location
				if (!this.sheets.has(loc.sheetId))
					throw new Error(`batchUpdate: unknown sheetId ${loc.sheetId}`)
			} else {
				throw new Error(`batchUpdate: unsupported request kind ${Object.keys(req)[0]}`)
			}
		}
		const maxWritten = new Map<number, number>()
		for (const req of requests) {
			if (req.updateCells) {
				const r = req.updateCells.range
				maxWritten.set(r.sheetId, Math.max(maxWritten.get(r.sheetId) ?? 0, r.endRowIndex - 1))
				const sh = this.sheets.get(r.sheetId)!
				while (sh.rows.length < r.endRowIndex) sh.rows.push({ cells: [], meta: [] })
				let ri = r.startRowIndex
				for (const row of req.updateCells.rows ?? []) {
					const gridRow = sh.rows[ri]
					row.values?.forEach((cell, ci) => {
						const col = r.startColumnIndex + ci
						const v = fakeCellValue(cell)
						// Cells without userEnteredValue are sparse keeps (native
						// semantics); explicit '' clears the cell.
						if (!(cell as { userEnteredValue?: unknown }).userEnteredValue) return
						gridRow.cells[col] = {
							effectiveValue: v,
							formattedValue: v == null ? null : String(v),
						}
					})
					ri++
				}
			} else if (req.appendCells) {
				const meta = this.tables.find((t) => t.tableId === req.appendCells?.tableId)
				const sid = req.appendCells.sheetId ?? meta?.sheetId
				const sh = this.sheets.get(sid!)!
				for (const row of req.appendCells.rows ?? []) {
					const cells: SheetsCell[] = (meta?.columns ?? []).map((_, ci) => {
						const cell = row.values?.[ci]
						const v = cell ? fakeCellValue(cell) : null
						return { effectiveValue: v, formattedValue: v == null ? null : String(v) }
					})
					while (cells.length < (row.values?.length ?? 0)) cells.push({ effectiveValue: null })
					sh.rows.push({ cells, meta: [] })
					if (meta) this.counts.set(meta.tableId, (this.counts.get(meta.tableId) ?? 0) + 1)
				}
			} else if (req.deleteDimension) {
				const r = req.deleteDimension.range
				const sh = this.sheets.get(r.sheetId)!
				sh.rows.splice(r.startIndex, r.endIndex - r.startIndex)
			} else if (req.deleteDeveloperMetadata) {
				for (const f of req.deleteDeveloperMetadata.dataFilters ?? []) {
					const mid = f.developerMetadataLookup?.metadataId
					if (mid !== undefined) this.deleteMetaForTest([mid])
				}
			} else if (req.createDeveloperMetadata) {
				const dm = req.createDeveloperMetadata.developerMetadata
				const sh = this.sheets.get(dm.location.sheetId)!
				const gridRow = sh.rows[dm.location.row - 1]
				if (gridRow)
					gridRow.meta.push({ key: dm.metadataKey, value: dm.metadataValue, id: this.seq++ })
			}
		}
		// Native tables grow when cells are written just below their range;
		// teach the fake counts so discovery sees the appended rows.
		for (const [sheetId, lastRow] of maxWritten) {
			for (const t of this.tables) {
				if (t.sheetId !== sheetId) continue
				const start = t.gridRange.startRowIndex
				const total = this.sheets.get(sheetId)?.rows.length ?? 0
				const current = this.counts.get(t.tableId) ?? 0
				if (lastRow >= start + current && total > start + current)
					this.counts.set(
						t.tableId,
						Math.min(total - start, current + (lastRow - (start + current) + 1))
					)
			}
		}
		this.refresh()
	}
	sheetRowCountForTest(sheetId: number): number {
		return this.sheets.get(sheetId)?.rows.length ?? 0
	}
	/** Provision a named sheet with a header row; returns its sheetId (test setup seam). */
	ensureSheetForTest(title: string, headers: string[]): number {
		for (const [sid, sh] of this.sheets) if (sh.title === title) return sid
		const sid = Math.max(101, ...this.sheets.keys()) + 1
		const sh = { sheetId: sid, title, rows: [] } as Sheet
		this.sheets.set(sid, sh)
		sh.rows.push({
			cells: headers.map((h) => ({ effectiveValue: h, formattedValue: h })),
			meta: [],
		})
		return sid
	}
	/** Read a raw window by sheetId (receipt-store seam + tests). */
	async readWindowForTest(
		sheetId: number,
		r0: number,
		r1: number,
		c0: number,
		c1: number
	): Promise<{ values: SheetsCell[][] }> {
		return this.readGridValues(this.spreadsheetId, {
			sheetId,
			startRowIndex: r0,
			endRowIndex: r1,
			startColumnIndex: c0,
			endColumnIndex: c1,
		})
	}
	// --- Synchronous seam implementations over sync-backed state (test double) ---
	getSpreadsheetMetadataSyncLeft(id: string) {
		if (id !== this.spreadsheetId) throw new Error(`Unknown spreadsheet '${id}'.`)
		return {
			tables: this.tables.map((t) => ({
				...t,
				columns: [...t.columns],
				gridRange: { ...t.gridRange },
			})),
		}
	}
	readGridValuesSyncLeft(_id: string, range: SheetsGridRange): { values: SheetsCell[][] } {
		const sh = this.sheets.get(range.sheetId)
		const w = range.endColumnIndex - range.startColumnIndex
		const out: SheetsCell[][] = []
		for (let r = range.startRowIndex; r < range.endRowIndex; r++) {
			const row = sh?.rows[r] ?? null
			const cells: SheetsCell[] = []
			for (let c = 0; c < w; c++) {
				const cell = row?.cells[range.startColumnIndex + c]
				cells.push(cell ? { ...cell } : { effectiveValue: null, formattedValue: null })
			}
			out.push(cells)
		}
		return { values: out }
	}
	readByMetadataSyncLeft(_id: string, mids: readonly number[]) {
		const want = new Set(mids)
		const rows: { metadataId: number; cells: SheetsCell[]; rowIndex: number }[] = []
		for (const sh of this.sheets.values())
			sh.rows.forEach((row, idx) => {
				for (const m of row.meta)
					if (want.has(m.id))
						rows.push({
							metadataId: m.id,
							cells: row.cells.map((c) => ({ ...c })),
							rowIndex: idx + 1,
						})
			})
		return { rows }
	}
	findRowMetadataSyncLeft(_id: string, key: string, values: readonly string[]) {
		const want = new Set(values)
		const out: SheetsRowMetadata[] = []
		for (const sh of this.sheets.values())
			sh.rows.forEach((row, idx) => {
				for (const m of row.meta)
					if (m.key === key && want.has(m.value))
						out.push({
							metadataId: m.id,
							key,
							value: m.value,
							rowIndex: idx + 1,
							sheetId: sh.sheetId,
						} as SheetsRowMetadata)
			})
		return out
	}
	createRowMetadataSyncLeft(
		_id: string,
		entries: { rowIndex: number; sheetId: number; value: string }[]
	) {
		const ids: number[] = []
		for (const e of entries) {
			const row = this.sheets.get(e.sheetId)?.rows[e.rowIndex - 1]
			if (!row) continue
			const nid = this.seq++
			row.meta.push({ key: 'linq.ts/row-id', value: e.value, id: nid })
			ids.push(nid)
		}
		return { ids }
	}
	deleteRowMetadataSyncLeft(_id: string, mids: readonly number[]): void {
		this.deleteMetaForTest(mids)
	}
	private locate(mid: number): { sheet: Sheet; row: Row } | null {
		for (const sheet of this.sheets.values())
			for (const row of sheet.rows) if (row.meta.some((m) => m.id === mid)) return { sheet, row }
		return null
	}
}

/** One native batchUpdate request over the fake grids (test seam). */
export interface FakeNativeRequest {
	appendCells?: {
		sheetId?: number
		tableId?: string
		rows?: {
			values?: {
				userEnteredValue?: {
					numberValue?: number
					stringValue?: string
					boolValue?: boolean
					errorValue?: unknown
				}
			}[]
		}[]
		fields?: string
	}
	deleteDeveloperMetadata?: {
		dataFilters?: { developerMetadataLookup?: { metadataId?: number } }[]
	}
	deleteDimension?: {
		range: {
			sheetId: number
			dimension: string
			startIndex: number
			endIndex: number
		}
	}
	updateCells?: {
		range: {
			sheetId: number
			startRowIndex: number
			endRowIndex: number
			startColumnIndex: number
			endColumnIndex: number
		}
		rows?: {
			values?: {
				userEnteredValue?: {
					numberValue?: number
					stringValue?: string
					boolValue?: boolean
					errorValue?: unknown
				}
			}[]
		}[]
	}
	createDeveloperMetadata?: {
		developerMetadata: {
			metadataKey: string
			metadataValue: string
			location: { row: number; sheetId: number }
			visibility?: string
		}
	}
	[kind: string]: unknown
}

function fakeCellValue(v: unknown): unknown {
	const ue = (
		v as { userEnteredValue?: { numberValue?: number; stringValue?: string; boolValue?: boolean } }
	)?.userEnteredValue
	if (!ue || typeof ue !== 'object') return null
	if ('numberValue' in ue) return ue.numberValue ?? null
	if ('boolValue' in ue) return ue.boolValue ?? null
	if ('stringValue' in ue) return ue.stringValue ?? ''
	return null
}
