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
	private locate(mid: number): { sheet: Sheet; row: Row } | null {
		for (const sheet of this.sheets.values())
			for (const row of sheet.rows) if (row.meta.some((m) => m.id === mid)) return { sheet, row }
		return null
	}
}
