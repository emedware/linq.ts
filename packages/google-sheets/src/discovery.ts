// Discovery: deferred table-name lookup + native metadata validation.
import { mapTransportError, SheetsError, withReadBackoff } from './errors'
import type {
	GoogleSheetsDiagnostics,
	SheetsScheduledTransportMarker,
	SheetsSpreadsheetMetadata,
	SheetsTableMeta,
	SheetsTransport,
} from './types'

export interface DiscoveryCache {
	tables: Map<string, SheetsTableMeta>
	fetchedAt: number
}
export function createDiscoveryCache(): DiscoveryCache {
	return { tables: new Map(), fetchedAt: 0 }
}

/** Fetch + validate native metadata (stable IDs, footer exclusion, dupes). */
export async function fetchDiscovery(opts: {
	spreadsheetId: string
	transport: SheetsTransport
	cache: DiscoveryCache
	diag?: GoogleSheetsDiagnostics
}): Promise<Map<string, SheetsTableMeta>> {
	const { spreadsheetId, transport, cache, diag } = opts
	diag?.requests.push({ op: 'getSpreadsheetMetadata' })
	let snap: SheetsSpreadsheetMetadata
	try {
		snap = await ((transport as SheetsTransport & SheetsScheduledTransportMarker).sheetsScheduled
			? transport.getSpreadsheetMetadata(spreadsheetId)
			: withReadBackoff(() => transport.getSpreadsheetMetadata(spreadsheetId), {
					isSafeRead: true,
				}))
	} catch (e) {
		throw mapTransportError(e, { spreadsheetId, operation: 'discover' })
	}
	const byName = new Map<string, SheetsTableMeta>()
	const seenNames = new Set<string>()
	const seenIds = new Set<string>()
	for (const t of snap.tables) {
		if (!t.tableName || t.tableName.trim() === '')
			throw new SheetsError('INVALID_SCHEMA', 'Native table with empty name is not queryable.', {
				spreadsheetId,
				operation: 'discover',
			})
		if (seenNames.has(t.tableName))
			throw new SheetsError('DUPLICATE_TABLE', `Duplicate native table name '${t.tableName}'.`, {
				spreadsheetId,
				table: t.tableName,
				operation: 'discover',
			})
		if (seenIds.has(t.tableId))
			throw new SheetsError('INVALID_SCHEMA', `Duplicate native table id '${t.tableId}'.`, {
				spreadsheetId,
				table: t.tableName,
				operation: 'discover',
			})
		seenNames.add(t.tableName)
		seenIds.add(t.tableId)
		const names = new Set<string>()
		for (const c of t.columns) {
			if (!c.columnName || c.columnName.trim() === '')
				throw new SheetsError(
					'INVALID_SCHEMA',
					`Table '${t.tableName}' has an empty column name.`,
					{ spreadsheetId, table: t.tableName, operation: 'discover' }
				)
			if (names.has(c.columnName))
				throw new SheetsError(
					'INVALID_SCHEMA',
					`Table '${t.tableName}' has duplicate column '${c.columnName}'.`,
					{ spreadsheetId, table: t.tableName, column: c.columnName, operation: 'discover' }
				)
			names.add(c.columnName)
		}
		byName.set(t.tableName, t)
	}
	cache.tables = byName
	cache.fetchedAt = Date.now()
	diag?.evaluatedLocally.push('discovery')
	return byName
}

/** Resolve one table, refreshing discovery on every terminal (fresh boundaries). */
export async function resolveTable(opts: {
	spreadsheetId: string
	tableName: string
	transport: SheetsTransport
	cache: DiscoveryCache
	diag?: GoogleSheetsDiagnostics
}): Promise<SheetsTableMeta> {
	const all = await fetchDiscovery({
		spreadsheetId: opts.spreadsheetId,
		transport: opts.transport,
		cache: opts.cache,
		diag: opts.diag,
	})
	const found = all.get(opts.tableName)
	if (!found)
		throw new SheetsError(
			'TABLE_NOT_FOUND',
			`Native table '${opts.tableName}' not found in spreadsheet '${opts.spreadsheetId}'.`,
			{ spreadsheetId: opts.spreadsheetId, table: opts.tableName, operation: 'from' }
		)
	return found
}
