// Native column decoding: formatted vs effective values, blanks, errors.
import { cellAddress, SheetsError } from './errors'
import type { SheetsCell, SheetsColumnMeta, SheetsDateCodec } from './types'

/** Decode one cell with table/column/cell context on failure. */
export function decodeCell(opts: {
	spreadsheetId: string
	tableName: string
	column: SheetsColumnMeta
	cell: SheetsCell
	rowNumber: number
	columnIndex: number
	dateCodec?: SheetsDateCodec | null
}): unknown {
	const { spreadsheetId, tableName, column, cell, rowNumber, columnIndex, dateCodec } = opts
	const ctx = {
		spreadsheetId,
		table: tableName,
		column: column.columnName,
		cell: cellAddress(columnIndex, rowNumber),
		operation: 'decode',
	}
	if (cell.error)
		throw new SheetsError(
			'DECODING',
			`Cell ${ctx.cell} in ${tableName}.${column.columnName} holds error ${cell.error}.`,
			ctx
		)
	const raw = cell.effectiveValue
	if (raw === null || raw === undefined) return null
	if (typeof raw === 'string' && raw === '') {
		// Empty-string writes clear; reads decode '' as '' for TEXT, null handled above via null.
		if (
			column.columnType === 'TEXT' ||
			column.columnType === 'DROPDOWN' ||
			column.columnType === 'UNSPECIFIED'
		)
			return raw
		return null
	}
	switch (column.columnType) {
		case 'TEXT':
		case 'DROPDOWN':
		case 'UNSPECIFIED':
			if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') return raw
			return raw
		case 'NUMBER':
		case 'CURRENCY':
		case 'PERCENT': {
			const n = typeof raw === 'number' ? raw : Number(raw)
			if (!Number.isFinite(n))
				throw new SheetsError(
					'DECODING',
					`Invalid number '${String(raw)}' at ${ctx.cell} in ${tableName}.${column.columnName}.`,
					ctx
				)
			return n
		}
		case 'BOOLEAN': {
			if (typeof raw === 'boolean') return raw
			if (typeof raw === 'string') {
				const s = raw.toLowerCase()
				if (s === 'true') return true
				if (s === 'false') return false
			}
			throw new SheetsError(
				'DECODING',
				`Invalid boolean '${String(raw)}' at ${ctx.cell} in ${tableName}.${column.columnName}.`,
				ctx
			)
		}
		case 'DATE':
		case 'TIME':
		case 'DATE_TIME': {
			if (typeof raw === 'number' && Number.isFinite(raw)) {
				if (dateCodec) return dateCodec.decode(column.columnType, raw)
				return raw
			}
			throw new SheetsError(
				'DECODING',
				`Invalid date serial '${String(raw)}' at ${ctx.cell} in ${tableName}.${column.columnName}.`,
				ctx
			)
		}
		case 'CHIP_UNSUPPORTED':
			throw new SheetsError(
				'UNSUPPORTED_COLUMN',
				`Column ${tableName}.${column.columnName} uses an unsupported chip type; supply a codec before retrieval.`,
				ctx
			)
		default:
			return raw
	}
}
