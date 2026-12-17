// Table-local CUD: sparse metadata-addressed updates, tableId appends, logical deletes.

import { decodeCell } from './decode'
import { mapTransportError, SheetsError } from './errors'
import { keyString } from './keys'
import type { SheetsCell, SheetsTableMeta, SheetsTransport, SheetsWriteOutcome } from './types'
import { SHEETS_ROW_METADATA_KEY } from './types'

export interface WriteCtx {
	spreadsheetId: string
	transport: SheetsTransport
	table: SheetsTableMeta
	keys: string[]
}

async function identitiesFor(
	ctx: WriteCtx,
	rows: Record<string, unknown>[]
): Promise<Map<string, { metadataId: number; rowIndex: number }[]>> {
	const ids = rows.map((r) => `${ctx.table.tableId}:${keyString(r, ctx.keys)}`)
	let found: { metadataId: number; value: string; rowIndex: number }[]
	try {
		found = (await ctx.transport.findRowMetadata(
			ctx.spreadsheetId,
			SHEETS_ROW_METADATA_KEY,
			ids
		)) as { metadataId: number; value: string; rowIndex: number }[]
	} catch (e) {
		throw mapTransportError(e, {
			spreadsheetId: ctx.spreadsheetId,
			table: ctx.table.tableName,
			operation: 'resolveMetadata',
		})
	}
	const byValue = new Map<string, { metadataId: number; rowIndex: number }[]>()
	for (const f of found) {
		const g = byValue.get(f.value) ?? []
		g.push({ metadataId: f.metadataId, rowIndex: f.rowIndex })
		byValue.set(f.value, g)
	}
	return byValue
}

export async function resolveTargets(
	ctx: WriteCtx,
	rows: Record<string, unknown>[]
): Promise<{ metadataId: number; rowIndex: number; key: string; row: Record<string, unknown> }[]> {
	const byValue = await identitiesFor(ctx, rows)
	const out: { metadataId: number; rowIndex: number; key: string; row: Record<string, unknown> }[] =
		[]
	for (const row of rows) {
		const id = `${ctx.table.tableId}:${keyString(row, ctx.keys)}`
		const hits = byValue.get(id) ?? []
		if (hits.length === 0)
			throw new SheetsError(
				'MISSING_METADATA',
				`No prepared metadata for key ${keyString(row, ctx.keys)} in '${ctx.table.tableName}'; run prepareTable first.`,
				{ table: ctx.table.tableName, operation: 'resolveMetadata' }
			)
		if (hits.length > 1)
			throw new SheetsError(
				'AMBIGUOUS_METADATA',
				`Ambiguous metadata for key ${keyString(row, ctx.keys)} in '${ctx.table.tableName}'.`,
				{ table: ctx.table.tableName, operation: 'resolveMetadata' }
			)
		out.push({ metadataId: hits[0].metadataId, rowIndex: hits[0].rowIndex, key: id, row })
	}
	return out
}

export function buildSparseUpdate(
	table: SheetsTableMeta,
	patch: Record<string, unknown>
): (unknown | null)[] {
	return table.columns.map((c) => {
		if (!(c.columnName in patch)) return null
		const v = patch[c.columnName]
		if (v === undefined) return null
		if (v === null) return ''
		return v
	})
}

export function assertNoFormulaOverwrite(
	table: SheetsTableMeta,
	patch: Record<string, unknown>,
	formulaColumns: Set<string>
): void {
	for (const k of Object.keys(patch)) {
		if (formulaColumns.has(k))
			throw new SheetsError(
				'FORMULA_CELL',
				`Refusing to overwrite formula column '${k}' in '${table.tableName}'.`,
				{ table: table.tableName, column: k, operation: 'update' }
			)
	}
}

export async function verifyKeyStillMatches(
	ctx: WriteCtx,
	targets: { metadataId: number; key: string }[],
	table?: { columns: { columnName: string }[]; gridRange?: { startColumnIndex?: number } }
): Promise<void> {
	let current: { rows: { metadataId: number; cells: { effectiveValue?: unknown }[] }[] }
	try {
		current = (await ctx.transport.readByMetadata(
			ctx.spreadsheetId,
			targets.map((t) => t.metadataId)
		)) as { rows: { metadataId: number; cells: { effectiveValue?: unknown }[] }[] }
	} catch (e) {
		throw mapTransportError(e, {
			spreadsheetId: ctx.spreadsheetId,
			table: ctx.table.tableName,
			operation: 'verifyKeys',
		})
	}
	const byId = new Map(current.rows.map((r) => [r.metadataId, r]))
	for (const t of targets) {
		const row = byId.get(t.metadataId)
		if (!row)
			throw new SheetsError(
				'STALE_TARGET',
				`Prepared target ${t.metadataId} disappeared before the write; nothing was mutated for that record.`,
				{ table: ctx.table.tableName, operation: 'verifyKeys' }
			)
		// getByDataFilter returns FULL-WIDTH rows (all sheet columns); the table may
		// start at a nonzero column (e.g. B:C). Slice to the table window first.
		const colOffset =
			table?.gridRange?.startColumnIndex ?? ctx.table.gridRange.startColumnIndex ?? 0
		const win = row.cells.slice(colOffset, colOffset + ctx.table.columns.length)
		const decoded: Record<string, unknown> = {}
		ctx.table.columns.forEach((c, i) => {
			const rawCell = win[i] ?? { effectiveValue: null }
			// Decode exactly like reads (same column types): e.g. NUMBER 3 matches
			// string '3' when the column was created untyped. Key compare must be
			// type-consistent with fetchTableRows.
			const cell: SheetsCell =
				typeof rawCell === 'object' && rawCell !== null && 'effectiveValue' in rawCell
					? (rawCell as SheetsCell)
					: { effectiveValue: rawCell as unknown }
			try {
				decoded[c.columnName] = decodeCell({
					spreadsheetId: ctx.spreadsheetId,
					tableName: ctx.table.tableName,
					column: c,
					cell,
					rowNumber: 0,
					columnIndex: i,
				})
			} catch {
				decoded[c.columnName] = cell.effectiveValue ?? null
			}
		})
		const now = `${ctx.table.tableId}:${keyString(decoded, ctx.keys)}`
		if (now !== t.key)
			throw new SheetsError(
				'KEY_MISMATCH',
				`Key mismatch for prepared target ${t.metadataId}: expected ${t.key}, found ${now} (cells=${JSON.stringify(row?.cells ?? null)?.slice(0, 300)}).`,
				{ table: ctx.table.tableName, operation: 'verifyKeys' }
			)
	}
}

export async function runUpdateByMetadata(
	ctx: WriteCtx,
	updates: { metadataId: number; key: string; sparse: (unknown | null)[] }[]
): Promise<SheetsWriteOutcome> {
	const outcome: SheetsWriteOutcome = { completed: 0, failed: [], indeterminate: false }
	for (const u of updates) {
		try {
			await ctx.transport.updateByMetadata(ctx.spreadsheetId, [
				{ metadataId: u.metadataId, values: u.sparse },
			])
			outcome.completed++
		} catch (e) {
			const mapped =
				e instanceof SheetsError
					? e
					: mapTransportError(e, {
							spreadsheetId: ctx.spreadsheetId,
							table: ctx.table.tableName,
							operation: 'update',
						})
			if (mapped.code === 'NETWORK' || (e as { indeterminate?: boolean })?.indeterminate === true) {
				outcome.indeterminate = true
			}
			outcome.failed.push({ metadataId: u.metadataId, message: mapped.message })
		}
	}
	return outcome
}
