// Test-only raw Sheets v4 observations for the live contract suite.
// Independent path from the provider transport: spreadsheets.get for
// metadata, spreadsheets.values.get for cell text/formulas, batchUpdate for
// setup/teardown/movement. Bearer header only; errors redacted at the edge.
import { liveFailureSummary, redactLiveText } from './setup'

const API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets'

export interface RawClient {
	getSpreadsheet(spreadsheetId: string): Promise<LiveSpreadsheetMeta>
	getValues(
		spreadsheetId: string,
		range: string
	): Promise<{ values?: unknown[][]; formulas?: unknown[][] }>
	getValuesWithFormulas(
		spreadsheetId: string,
		range: string
	): Promise<{ values?: unknown[][]; formulas?: unknown[][] }>
	batchUpdate(spreadsheetId: string, requests: unknown[]): Promise<{ replies?: unknown[] }>
	valuesUpdate(
		spreadsheetId: string,
		range: string,
		values: unknown[][],
		valueInputOption?: 'USER_ENTERED' | 'RAW'
	): Promise<{ updatedRows?: number }>
	valuesBatchUpdateByDataFilter(
		spreadsheetId: string,
		data: { dataFilter: { gridRange: unknown }; majorDimension: 'ROWS'; values: unknown[][] }[],
		valueInputOption?: 'USER_ENTERED' | 'RAW'
	): Promise<{ totalUpdatedRows?: number }>
	readonly requestCount: number
}

export interface LiveSheetTable {
	tableId: string
	name: string
	range?: {
		startRowIndex?: number
		endRowIndex?: number
		startColumnIndex?: number
		endColumnIndex?: number
	}
	columnProperties?: { columnIndex?: number; columnName?: string; columnType?: string }[]
}

export interface LiveSheetMeta {
	developerMetadata?: { metadataKey?: string; metadataValue?: string }[]
	properties?: { sheetId?: number; title?: string }
	tables?: LiveSheetTable[]
}

export interface LiveSpreadsheetMeta {
	sheets?: LiveSheetMeta[]
}

export function findSheet(meta: LiveSpreadsheetMeta, title: string): LiveSheetMeta | null {
	for (const s of meta.sheets ?? []) if (s.properties?.title === title) return s
	return null
}

export function findTable(meta: LiveSpreadsheetMeta, tableName: string): LiveSheetMeta | null {
	for (const s of meta.sheets ?? [])
		for (const t of s.tables ?? []) if (t.name === tableName) return s
	return null
}

export function createRawClient(getToken: () => Promise<string>): RawClient {
	let requestCount = 0
	const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
	async function authed(path: string, init: RequestInit, op: string): Promise<unknown> {
		// Quota-reactive retry (add-sheets-request-scheduler): the raw live
		// path shares the provider's per-user quota; a 429/403-rate-limit or
		// transient 5xx waits (Retry-After lower bound, capped backoff with
		// jitter) instead of failing the scenario. Reads and idempotent
		// setup/teardown mutations are safe to retry here — the raw client
		// is test-only observation/setup, never the provider transport.
		for (let attempt = 1; ; attempt++) {
			try {
				return await authedOnce(path, init, op)
			} catch (e) {
				const status = (e as { status?: number })?.status
				const retryable =
					status === 429 || status === 500 || status === 502 || status === 503 || status === 504
				if (!retryable || attempt >= 8) throw e
				const hint = (e as { retryAfterMs?: number })?.retryAfterMs
				const backoff = Math.min(1000 * 2 ** (attempt - 1), 32_000)
				const jittered = backoff + Math.floor(Math.random() * backoff * 0.25)
				await sleep(hint !== undefined ? Math.max(jittered, hint) : jittered)
			}
		}
	}
	async function authedOnce(path: string, init: RequestInit, op: string): Promise<unknown> {
		let token: string
		try {
			token = await getToken()
		} catch (err) {
			throw new Error(
				redactLiveText(`Sheets live auth failed (${op}): ${(err as Error)?.message ?? err}`)
			)
		}
		if (!token) throw new Error(`Sheets live auth returned no token (${op}); check ADC/WIF.`)
		requestCount++
		let res: Response
		try {
			res = await fetch(path, {
				...init,
				headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
			})
		} catch (err) {
			throw new Error(
				redactLiveText(`Sheets live network failed (${op}): ${(err as Error)?.message ?? err}`)
			)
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
				detail = (JSON.parse(body) as { error?: { message?: string } })?.error?.message ?? body
			} catch {
				detail = body
			}
		} catch {
			/* status-only */
		}
		const retryAfter =
			typeof (res.headers as { get?: (n: string) => string | null })?.get === 'function'
				? res.headers.get('Retry-After')
				: null
		const retryAfterSec =
			retryAfter != null && /^\d+$/.test(retryAfter.trim())
				? Number(retryAfter.trim()) * 1000
				: undefined
		const err = new Error(
			redactLiveText(
				`Sheets live ${op} failed: HTTP ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`
			)
		) as Error & { status: number; retryAfterMs?: number }
		err.status = res.status
		if (retryAfterSec !== undefined) err.retryAfterMs = retryAfterSec
		throw err
	}
	return {
		get requestCount() {
			return requestCount
		},
		getSpreadsheet: (id) =>
			authed(
				`${API_BASE}/${encodeURIComponent(id)}?includeGridData=false&fields=sheets.properties,sheets.tables,sheets.developerMetadata`,
				{ method: 'GET' },
				'raw:spreadsheets.get'
			) as Promise<LiveSpreadsheetMeta>,
		getValues: (id, range) =>
			authed(
				`${API_BASE}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`,
				{ method: 'GET' },
				'raw:values.get'
			) as Promise<{ values?: unknown[][]; formulas?: unknown[][] }>,
		getValuesWithFormulas: (id, range) =>
			authed(
				`${API_BASE}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMULA&dateTimeRenderOption=FORMATTED_STRING`,
				{ method: 'GET' },
				'raw:values.get-formula'
			) as Promise<{ values?: unknown[][]; formulas?: unknown[][] }>,
		batchUpdate: (id, requests) =>
			authed(
				`${API_BASE}/${encodeURIComponent(id)}:batchUpdate`,
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ requests, includeSpreadsheetInResponse: false }),
				},
				'raw:batchUpdate'
			) as Promise<{ replies?: unknown[] }>,
		valuesUpdate: (id, range, values, valueInputOption = 'USER_ENTERED') =>
			authed(
				`${API_BASE}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?valueInputOption=${valueInputOption}`,
				{
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ range, majorDimension: 'ROWS', values }),
				},
				'raw:values.update'
			) as Promise<{ updatedRows?: number }>,
		valuesBatchUpdateByDataFilter: (id, data, valueInputOption = 'USER_ENTERED') =>
			authed(
				`${API_BASE}/${encodeURIComponent(id)}/values:batchUpdateByDataFilter`,
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ valueInputOption, data }),
				},
				'raw:values.batchUpdateByDataFilter'
			) as Promise<{ totalUpdatedRows?: number }>,
	}
}

export function summarizeStage(stage: string, requestCount: number, err: unknown = null): string {
	const base = `[${stage}] requests=${requestCount}`
	return err ? `${base} FAILED: ${liveFailureSummary(stage, err)}` : `${base} ok`
}
