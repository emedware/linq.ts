// Keys + metadata lifecycle: validation, prepareTable, reconciliation.

import type { DiscoveryCache } from './discovery'
import { fetchDiscovery } from './discovery'
import { mapTransportError, SheetsError } from './errors'
import type { SheetsTableMeta, SheetsTransport } from './types'
import { SHEETS_ROW_METADATA_KEY } from './types'

export function keyString(row: Record<string, unknown>, keys: string[]): string {
	return JSON.stringify(keys.map((k) => row[k] ?? null))
}
export function validateKeys(
	table: SheetsTableMeta,
	keys: string[] | undefined,
	op: string
): string[] {
	if (!keys || keys.length === 0)
		throw new SheetsError(
			'MISSING_KEY',
			`Table '${table.tableName}' declares no logical keys; supply keys for '${op}'.`,
			{ table: table.tableName, operation: op }
		)
	for (const k of keys)
		if (!table.columns.some((c) => c.columnName === k))
			throw new SheetsError(
				'MISSING_KEY',
				`Key column '${k}' is not a native column of '${table.tableName}'.`,
				{ table: table.tableName, column: k, operation: op }
			)
	return keys
}
export function validateRowKeys(
	row: Record<string, unknown>,
	keys: string[],
	ctx: { table: string }
): void {
	for (const k of keys) {
		const v = row[k]
		if (v === null || v === undefined || v === '')
			throw new SheetsError('MISSING_KEY', `Row is missing key column '${k}' in '${ctx.table}'.`, {
				table: ctx.table,
				column: k,
				operation: 'validateKeys',
			})
	}
}

/** Explicit metadata preparation: scan records, attach compact table-scoped IDs. */
export async function prepareTable(opts: {
	spreadsheetId: string
	transport: SheetsTransport
	cache: DiscoveryCache
	tableName: string
	keys: string[]
	readRows: (t: SheetsTableMeta) => Promise<Record<string, unknown>[]>
}): Promise<{ prepared: number; skipped: number; reconciled: number }> {
	const all = await fetchDiscovery({
		spreadsheetId: opts.spreadsheetId,
		transport: opts.transport,
		cache: opts.cache,
	})
	const table = all.get(opts.tableName)
	if (!table)
		throw new SheetsError('TABLE_NOT_FOUND', `Native table '${opts.tableName}' not found.`, {
			table: opts.tableName,
			operation: 'prepareTable',
		})
	const keys = validateKeys(table, opts.keys, 'prepareTable')
	const rows = await opts.readRows(table)
	const seen = new Map<string, number>()
	for (const row of rows) {
		validateRowKeys(row as Record<string, unknown>, keys, { table: table.tableName })
		const ks = keyString(row as Record<string, unknown>, keys)
		seen.set(ks, (seen.get(ks) ?? 0) + 1)
	}
	for (const [ks, n] of seen)
		if (n > 1)
			throw new SheetsError(
				'DUPLICATE_KEY',
				`Duplicate key ${ks} in '${table.tableName}': resolve duplicates before preparing.`,
				{ table: table.tableName, operation: 'prepareTable' }
			)
	if (rows.length === 0) return { prepared: 0, skipped: 0, reconciled: 0 }
	const identities = rows.map(
		(r) => `${table.tableId}:${keyString(r as Record<string, unknown>, keys)}`
	)
	let existing: { metadataId: number; value: string; rowIndex: number }[] = []
	try {
		existing = (await opts.transport.findRowMetadata(
			opts.spreadsheetId,
			SHEETS_ROW_METADATA_KEY,
			identities
		)) as { metadataId: number; value: string; rowIndex: number }[]
	} catch (e) {
		throw mapTransportError(e, {
			spreadsheetId: opts.spreadsheetId,
			table: table.tableName,
			operation: 'prepareTable',
		})
	}
	// Expected 1-based sheet row for each identity under the current grid
	// convention. Entries written under an older convention (or drifted after
	// row insert/delete above the table) are removed and re-attached below.
	const expectedRow = (i: number) => table.gridRange.startRowIndex + i + 1
	const misplaced = existing.filter((e) => {
		const i = identities.indexOf(e.value)
		return i >= 0 && e.rowIndex !== expectedRow(i)
	})
	if (misplaced.length > 0) {
		try {
			await opts.transport.deleteRowMetadata(
				opts.spreadsheetId,
				misplaced.map((e) => e.metadataId)
			)
		} catch (e) {
			throw mapTransportError(e, {
				spreadsheetId: opts.spreadsheetId,
				table: table.tableName,
				operation: 'prepareTable',
			})
		}
	}
	const have = new Set(existing.filter((e) => !misplaced.includes(e)).map((e) => e.value))
	const needIdx: number[] = []
	identities.forEach((id, i) => {
		if (!have.has(id)) needIdx.push(i)
	})
	if (needIdx.length === 0)
		return { prepared: 0, skipped: rows.length, reconciled: misplaced.length }
	// Convert the 0-based grid position to a 1-based metadata row.
	const entries = needIdx.map((i) => ({
		rowIndex: table.gridRange.startRowIndex + i + 1,
		sheetId: table.sheetId,
		value: identities[i],
	}))
	try {
		await opts.transport.createRowMetadata(opts.spreadsheetId, entries)
	} catch (e) {
		throw mapTransportError(e, {
			spreadsheetId: opts.spreadsheetId,
			table: table.tableName,
			operation: 'prepareTable',
		})
	}
	const reconciled = misplaced.filter((e) => needIdx.includes(identities.indexOf(e.value))).length
	return { prepared: needIdx.length, skipped: rows.length - needIdx.length, reconciled }
}
