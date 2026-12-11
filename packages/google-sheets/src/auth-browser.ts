// Browser-only Google OAuth (GIS token client) + fetch-based SheetsTransport.
// Import from '@linq.ts/google-sheets/auth-browser' — never from core entry.
// Core (index.ts) stays credential-free and never imports this file.
// Tokens live in memory only; never written to storage by the library.
import { mapTransportError, SheetsError, withReadBackoff } from './errors'
import type {
	SheetsCell,
	SheetsGridRange,
	SheetsRowMetadata,
	SheetsSpreadsheetMetadata,
	SheetsTableMeta,
	SheetsTransport,
} from './types'
import { SHEETS_ROW_METADATA_KEY } from './types'

/** OAuth request shape for `requestGoogleAccessToken`. */
export interface GoogleAccessTokenRequest {
	/** Google Cloud console OAuth client ID (Web application type). */
	clientId: string
	/** OAuth scopes. Defaults to spreadsheets-only. */
	scopes?: string | string[]
}

/** Minimal GIS token-client surface (local so Node builds need no DOM lib). */
interface GisTokenClient {
	requestAccessToken: (opts?: { prompt?: string }) => void
}

declare const document: any

const GIS_SRC = 'https://accounts.google.com/gsi/client'
const DEFAULT_SCOPE = 'https://www.googleapis.com/auth/spreadsheets'
const API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets'

let gisLoad: Promise<void> | null = null
let cachedToken: { token: string; expiresAt: number } | null = null

function scopesString(scopes?: string | string[]): string {
	if (!scopes) return DEFAULT_SCOPE
	return Array.isArray(scopes) ? scopes.join(' ') : scopes
}

/** Lazily inject the GIS script once per page load. */
function loadGis(): Promise<void> {
	if (typeof document === 'undefined') {
		return Promise.reject(
			new SheetsError('AUTH', 'Google login requires a browser (no document global).', {
				operation: 'login',
			})
		)
	}
	const g = (globalThis as Record<string, any>).google
	if (g?.accounts?.oauth2) return Promise.resolve()
	if (gisLoad) return gisLoad
	gisLoad = new Promise<void>((resolve, reject) => {
		const el = document.createElement('script')
		el.src = GIS_SRC
		el.async = true
		el.defer = true
		el.onload = () => resolve()
		el.onerror = () =>
			reject(
				new SheetsError(
					'AUTH',
					'Failed to load Google Identity Services; check network and content blockers.',
					{ operation: 'login' }
				)
			)
		document.head.appendChild(el)
	})
	return gisLoad
}

/**
 * Run the GIS token-client flow, returning an in-memory access token.
 * Cached in module memory until shortly before expiry; call again for a
 * silent refresh (GIS falls back to a popup when interaction is required).
 */
export async function requestGoogleAccessToken(req: GoogleAccessTokenRequest): Promise<string> {
	if (!req?.clientId) {
		throw new SheetsError('AUTH', 'requestGoogleAccessToken requires a Google OAuth clientId.', {
			operation: 'login',
		})
	}
	const now = Date.now()
	if (cachedToken && cachedToken.expiresAt - 60_000 > now) return cachedToken.token
	await loadGis()
	const oauth2 = (globalThis as Record<string, any>).google?.accounts?.oauth2
	if (!oauth2?.initTokenClient) {
		throw new SheetsError('AUTH', 'Google Identity Services unavailable after script load.', {
			operation: 'login',
		})
	}
	const scope = scopesString(req.scopes)
	return new Promise<string>((resolve, reject) => {
		let client: GisTokenClient
		try {
			client = oauth2.initTokenClient({
				client_id: req.clientId,
				scope,
				callback: (resp: { access_token?: string; expires_in?: number; error?: string }) => {
					if (resp?.error || !resp?.access_token) {
						reject(
							new SheetsError(
								'AUTH',
								`Google login failed${resp?.error ? `: ${resp.error}` : ' (no token returned)'}.`,
								{ operation: 'login' }
							)
						)
						return
					}
					const ttl = typeof resp.expires_in === 'number' ? resp.expires_in * 1000 : 3_600_000
					cachedToken = { token: resp.access_token, expiresAt: Date.now() + ttl }
					resolve(resp.access_token)
				},
			})
		} catch (err) {
			reject(mapTransportError(err, { operation: 'login' }))
			return
		}
		try {
			client.requestAccessToken({ prompt: '' })
		} catch (err) {
			reject(mapTransportError(err, { operation: 'login' }))
		}
	})
}

/** Clear the in-memory token (e.g. on logout). */
export function clearGoogleAccessToken(): void {
	cachedToken = null
}

/** Token supplier for `createFetchSheetsTransport`. */
export type TokenSupplier = () => Promise<string> | string

export interface FetchSheetsTransportOptions {
	/** Fetch implementation (defaults to global fetch). Tests inject a stub. */
	fetchFn?: typeof fetch
	/** Base backoff between quota retries on safe reads (ms). */
	backoffBaseMs?: number
}

function errStatus(err: unknown): number | null {
	const s = (err as { status?: unknown })?.status
	return typeof s === 'number' ? s : null
}

/** Throw a transport-level failure without credential material. */
function httpError(status: number, op: string, detail?: string): never {
	const e = new Error(`Sheets HTTP ${status}${detail ? `: ${detail}` : ''}`) as Error & {
		status: number
	}
	e.status = status
	throw mapTransportError(e, { operation: op })
}

function cellFromApi(raw: any): SheetsCell {
	if (raw == null || typeof raw !== 'object') return { effectiveValue: null, formattedValue: null }
	const ev = raw.effectiveValue ?? raw.unformattedValue ?? null
	let effectiveValue: unknown = null
	if (ev != null && typeof ev === 'object') {
		// Numbers may arrive as { numberValue } OR as a formatted string (untyped
		// columns, locale rendering). Prefer the typed value; coerce numeric
		// strings so decode + key comparison stay type-consistent.
		const sv = ev.stringValue
		if (typeof sv === 'string' && sv.trim() !== '' && Number.isFinite(Number(sv))) {
			effectiveValue = Number(sv)
		} else {
			effectiveValue =
				sv ?? ev.numberValue ?? ev.boolValue ?? ev.formulaValue ?? ev.errorValue ?? null
		}
	} else {
		effectiveValue = ev
	}
	return {
		effectiveValue,
		formattedValue: raw.formattedValue ?? (effectiveValue == null ? null : String(effectiveValue)),
		formula: raw.userEnteredValue?.formulaValue ?? raw.formula ?? null,
		error: raw.effectiveValue?.errorValue?.message ?? raw.error ?? null,
	}
}

function upperType(raw: unknown): SheetsTableMeta['columns'][number]['columnType'] {
	const v = typeof raw === 'string' ? raw.toUpperCase() : ''
	const known = [
		'TEXT',
		'NUMBER',
		'CURRENCY',
		'PERCENT',
		'BOOLEAN',
		'DROPDOWN',
		'DATE',
		'TIME',
		'DATE_TIME',
		'CHIP_UNSUPPORTED',
		'UNSPECIFIED',
	]
	return (known.includes(v) ? v : 'UNSPECIFIED') as SheetsTableMeta['columns'][number]['columnType']
}

function parseTablesResponse(json: any, spreadsheetId: string): SheetsSpreadsheetMetadata {
	const tables: SheetsTableMeta[] = []
	const push = (t: any, fallbackSheet: { id: number; title: string } | null) => {
		if (!t) return
		const tableId = t.tableId ?? t.id
		const tableName = t.tableName ?? t.name ?? t.displayName
		if (!tableId || !tableName) return
		// API v4 Table: { name, tableId, range, columnProperties: [{ columnIndex, columnName, columnType }] }.
		const rawCols = t.columnProperties ?? t.columns ?? t.columnMetas ?? []
		const list = (Array.isArray(rawCols) ? rawCols : []).map((c: any, i: number) => ({
			columnName: String(c?.columnName ?? c?.name ?? c?.displayName ?? ''),
			columnType: upperType(c?.columnType ?? c?.dataType),
			// columnIndex is sparse in live responses (first column may omit it);
			// fall back to position, then offset by the table range start.
			_index: typeof c?.columnIndex === 'number' ? c.columnIndex : i,
		}))
		list.sort((a, b) => a._index - b._index)
		const grid = t.gridRange ?? t.range ?? null
		const rangeStartCol = grid?.startColumnIndex ?? 0
		const cols = list.map(({ columnName, columnType }) => ({ columnName, columnType }))
		// Live ranges omit sheetId (it lives on sheets[].properties); the fallback
		// carries it. Table ranges INCLUDE the header row: 0-based [s, e) covers
		// 1-based rows s+1 (header) .. e; the 0-based data start is s+1. Footer (when
		// present) occupies the last range row and is excluded too.
		const sheetId = grid?.sheetId ?? t.sheetId ?? fallbackSheet?.id ?? 0
		const hasFooter = Boolean(t.hasFooter ?? t.totalsRow ?? t.showTotalsRow ?? false)
		tables.push({
			tableId: String(tableId),
			tableName: String(tableName),
			sheetId,
			sheetTitle: t.sheetTitle ?? fallbackSheet?.title ?? '',
			columns: cols,
			gridRange: {
				sheetId,
				startRowIndex: (grid?.startRowIndex ?? 0) + 1,
				endRowIndex: (grid?.endRowIndex ?? cols.length) - (hasFooter ? 1 : 0),
				startColumnIndex: rangeStartCol,
				endColumnIndex: grid?.endColumnIndex ?? rangeStartCol + cols.length,
			},
			hasFooter,
		})
	}
	if (Array.isArray(json?.tables)) for (const t of json.tables) push(t, null)
	if (Array.isArray(json?.sheets)) {
		for (const s of json.sheets) {
			const fallback = s?.properties
				? { id: s.properties.sheetId ?? 0, title: s.properties.title ?? '' }
				: null
			const list = s?.tables ?? s?.table ?? []
			for (const t of Array.isArray(list) ? list : [list]) push(t, fallback)
		}
	}
	if (tables.length === 0) {
		throw new SheetsError(
			'INVALID_SCHEMA',
			`No native tables found in spreadsheet '${spreadsheetId}'; create one via Format > Convert to table.`,
			{ spreadsheetId, operation: 'discover' }
		)
	}
	return { tables }
}

/**
 * Fetch-based `SheetsTransport` over the Sheets v4 REST API.
 * Auth lives here (Bearer from `getToken`); the provider never sees secrets.
 * Safe reads retry with backoff; uncertain appends surface INDETERMINATE.
 */
export function createFetchSheetsTransport(
	getToken: TokenSupplier,
	options: FetchSheetsTransportOptions = {}
): SheetsTransport {
	const fetchFn = options.fetchFn ?? ((globalThis as Record<string, any>).fetch as typeof fetch)
	if (typeof fetchFn !== 'function') {
		throw new SheetsError('NETWORK', 'No fetch implementation available in this environment.', {
			operation: 'transport',
		})
	}
	const backoffBaseMs = options.backoffBaseMs ?? 150

	async function authed(path: string, init: RequestInit, op: string): Promise<any> {
		let token: string
		try {
			token = await getToken()
		} catch (err) {
			throw mapTransportError(err, { operation: op })
		}
		if (!token)
			throw new SheetsError('AUTH', `Missing access token for Sheets ${op}.`, { operation: op })
		const headers = { ...((init.headers as Record<string, string>) ?? {}) }
		// Token in header only; never interpolated into errors below.
		headers.Authorization = `Bearer ${token}`
		let res: Response
		try {
			res = await fetchFn(path, { ...init, headers })
		} catch (err) {
			throw mapTransportError(err, { operation: op })
		}
		if (res.ok) {
			if (res.status === 204) return null
			const t = await res.text()
			if (!t) return null
			try {
				return JSON.parse(t)
			} catch {
				return t
			}
		}
		let detail = ''
		try {
			const body = await res.text()
			try {
				const parsed = JSON.parse(body) as { error?: { message?: string } }
				detail = (parsed?.error?.message ?? body).slice(0, 200)
			} catch {
				detail = body.slice(0, 200)
			}
		} catch {
			// status-only
		}
		httpError(res.status, op, detail)
	}

	const safeRead = <T>(op: () => Promise<T>): Promise<T> =>
		withReadBackoff(op, { isSafeRead: true, baseMs: backoffBaseMs })

	async function ensureColumnProperties(spreadsheetId: string, json: any): Promise<any> {
		// Live spreadsheets.get may omit columnProperties (or return []).
		// Recover names from the table header row (first row of range).
		const sheets = json?.sheets
		if (!Array.isArray(sheets)) return json
		const needs = sheets.some((s: any) =>
			(s?.tables ?? []).some(
				(t: any) => !Array.isArray(t?.columnProperties) || t.columnProperties.length === 0
			)
		)
		if (!needs) return json
		for (const s of sheets) {
			for (const t of s?.tables ?? []) {
				if (Array.isArray(t?.columnProperties) && t.columnProperties.length > 0) continue
				const r = t?.range
				if (!r) continue
				const a1 = `R${(r.startRowIndex ?? 0) + 1}C${(r.startColumnIndex ?? 0) + 1}:R${(r.startRowIndex ?? 0) + 1}C${Math.max(r.startColumnIndex ?? 0, (r.endColumnIndex ?? 1) - 1) + 1}`
				try {
					const values = await authed(
						`${API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(a1)}?majorDimension=ROWS`,
						{ method: 'GET' },
						'getSpreadsheetMetadata'
					)
					const headers: unknown[] = values?.values?.[0] ?? []
					t.columnProperties = headers.map((h, i) => ({
						columnIndex: i,
						columnName: String(h ?? ''),
					}))
				} catch {
					// keep missing; parseTablesResponse decides
				}
			}
		}
		return json
	}

	return {
		async getSpreadsheetMetadata(spreadsheetId: string) {
			return safeRead(async () => {
				// NOTE: columnProperties may be absent from spreadsheets.get;
				// missing columns are recovered from the table header row (see below).
				const json = await authed(
					`${API_BASE}/${encodeURIComponent(spreadsheetId)}?includeGridData=false&fields=spreadsheetId,properties.title,sheets.properties,sheets.tables`,
					{ method: 'GET' },
					'getSpreadsheetMetadata'
				)
				const withCols = await ensureColumnProperties(spreadsheetId, json)
				try {
					return parseTablesResponse(withCols, spreadsheetId)
				} catch (err) {
					throw mapTransportError(err, { spreadsheetId, operation: 'discover' })
				}
			})
		},
		async readGridValues(spreadsheetId: string, range: SheetsGridRange) {
			return safeRead(async () => {
				const json = await authed(
					`${API_BASE}/${encodeURIComponent(spreadsheetId)}:getByDataFilter`,
					{
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							dataFilters: [
								{
									gridRange: range,
								},
							],
							includeGridData: true,
						}),
					},
					'readGridValues'
				)
				const sheets = json?.sheets ?? []
				const first = Array.isArray(sheets) ? sheets[0] : null
				const rowData = first?.data?.[0]?.rowData ?? []
				const values: SheetsCell[][] = []
				for (const row of rowData) values.push(((row?.values ?? []) as any[]).map(cellFromApi))
				return { values }
			})
		},
		async readByMetadata(spreadsheetId: string, metadataIds: readonly number[]) {
			return safeRead(async () => {
				// One request per metadata id. A single multi-filter
				// getByDataFilter lets the API pair metadata to grid rows by
				// position, which misaligns when rows shift (sticky headers,
				// hidden/filtered rows). Per-id responses are self-pairing.
				const rows: { metadataId: number; cells: SheetsCell[]; rowIndex: number }[] = []
				for (const metadataId of metadataIds) {
					const json = await authed(
						`${API_BASE}/${encodeURIComponent(spreadsheetId)}:getByDataFilter`,
						{
							method: 'POST',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({
								dataFilters: [{ developerMetadataLookup: { metadataId } }],
								includeGridData: true,
							}),
						},
						'readByMetadata'
					)
					const sheets = json?.sheets ?? []
					// Sheet rows are 1-based: grid rowData[i] in a block with
					// startRow s sits at sheet row s + i + 1. The metadata's own
					// dimensionRange selects within the response: offset the
					// response block start by (loc - blockStart).
					const dev = (json?.matchedDeveloperMetadata as any[])?.[0]?.developerMetadata
					const locStart = dev?.location?.dimensionRange?.startIndex
					// Collect every grid row with its 1-based sheet row, then pick by the
					// metadata location (locStart is 0-based).
					const gridRows: { cells: SheetsCell[]; sheetRow: number }[] = []
					for (const s of sheets) {
						for (const d of s?.data ?? []) {
							const base = d?.startRow ?? 0
							const list = d?.rowData ?? []
							for (let i = 0; i < list.length; i++) {
								gridRows.push({
									cells: ((list[i]?.values ?? []) as any[]).map(cellFromApi),
									sheetRow: base + i + 1,
								})
							}
						}
					}
					if (gridRows.length > 0) {
						const wantRow = typeof locStart === 'number' ? locStart + 1 : gridRows[0].sheetRow
						const hit = gridRows.find((g) => g.sheetRow === wantRow) ?? gridRows[0]
						rows.push({ metadataId, cells: hit.cells, rowIndex: hit.sheetRow })
					}
				}
				return { rows }
			})
		},
		async updateByMetadata(spreadsheetId, updates) {
			const json = await authed(
				`${API_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchUpdateByDataFilter`,
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						valueInputOption: 'USER_ENTERED',
						data: updates.map((u) => ({
							dataFilter: { developerMetadataLookup: { metadataId: u.metadataId } },
							majorDimension: 'ROWS',
							values: [u.values],
						})),
					}),
				},
				'updateByMetadata'
			)
			return { updated: json?.totalUpdatedRows ?? updates.length }
		},
		async appendToTable(spreadsheetId, tableId, values, sheetId?: number) {
			let json: any
			try {
				json = await authed(
					`${API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
					{
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							requests: [
								{
									appendCells: {
										...(typeof sheetId === 'number' ? { sheetId } : null),
										tableId,
										rows: [{ values: values.map(toCellValue) }],
										fields: 'userEnteredValue',
									},
								},
							],
							includeSpreadsheetInResponse: false,
						}),
					},
					'appendToTable'
				)
			} catch (err) {
				const status = errStatus(err)
				if (err instanceof SheetsError && err.code === 'INDETERMINATE') throw err
				if (
					err instanceof SheetsError &&
					(err.code === 'NETWORK' || err.code === 'QUOTA' || status === 500 || status === 503)
				) {
					throw new SheetsError(
						'INDETERMINATE',
						`Append may have completed but confirmation was lost (${err.message}); recover with prepareTable (do not re-append).`,
						{ spreadsheetId, operation: 'appendToTable' }
					)
				}
				throw err
			}
			const updatedRange: string | undefined =
				json?.replies?.[0]?.appendCells?.updates?.updatedRange ??
				json?.replies?.[0]?.appendCells?.tableRange
			return { appendedRowIndex: updatedRange ? parseA1Row(updatedRange) : null }
		},
		async createRowMetadata(spreadsheetId, entries) {
			const json = await authed(
				`${API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						requests: entries.map((e) => ({
							createDeveloperMetadata: {
								developerMetadata: {
									metadataKey: SHEETS_ROW_METADATA_KEY,
									metadataValue: e.value,
									location: {
										dimensionRange: {
											sheetId: e.sheetId,
											dimension: 'ROWS',
											startIndex: e.rowIndex - 1,
											endIndex: e.rowIndex,
										},
									},
									visibility: 'DOCUMENT',
								},
							},
						})),
					}),
				},
				'createRowMetadata'
			)
			const ids: number[] = ((json?.replies ?? []) as any[])
				.map((r) => r?.createDeveloperMetadata?.developerMetadata?.metadataId)
				.filter((v: unknown) => typeof v === 'number')
			return { ids }
		},
		async deleteRowMetadata(spreadsheetId, metadataIds: readonly number[]) {
			await authed(
				`${API_BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						requests: metadataIds.map((metadataId) => ({
							deleteDeveloperMetadata: {
								dataFilter: { developerMetadataLookup: { metadataId } },
							},
						})),
					}),
				},
				'deleteRowMetadata'
			)
		},
		async findRowMetadata(spreadsheetId, key, values) {
			const out: SheetsRowMetadata[] = await safeRead(async () => {
				const json = await authed(
					`${API_BASE}/${encodeURIComponent(spreadsheetId)}/developerMetadata:search`,
					{
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							dataFilters: values.map((value) => ({
								developerMetadataLookup: { metadataKey: key, metadataValue: value },
							})),
						}),
					},
					'findRowMetadata'
				)
				const matched = json?.matchedDeveloperMetadata ?? []
				return (matched as any[]).map((m) => ({
					metadataId: m?.developerMetadata?.metadataId as number,
					key,
					value: m?.developerMetadata?.metadataValue as string,
					rowIndex: (m?.developerMetadata?.location?.dimensionRange?.startIndex ?? 0) + 1,
					sheetId: m?.developerMetadata?.location?.dimensionRange?.sheetId ?? 0,
				})) as SheetsRowMetadata[]
			})
			return out
		},
	}
}

function toCellValue(v: unknown): Record<string, unknown> {
	if (v == null || v === '') return {}
	if (typeof v === 'number') return { userEnteredValue: { numberValue: v } }
	if (typeof v === 'boolean') return { userEnteredValue: { boolValue: v } }
	return { userEnteredValue: { stringValue: String(v) } }
}

function parseA1Row(updatedRange: string): number | null {
	const m = updatedRange.match(/.*?(\d+)(?::|$)/)
	if (!m) return null
	const n = Number.parseInt(m[1], 10)
	return Number.isFinite(n) ? n : null
}
