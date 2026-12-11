// Test-only live resource helpers: per-run IDs, owned worksheets, typed
// native tables, bounded readiness polling, exact-ID teardown, and 24h
// age-qualified cleanup selection. Deterministic over an injected minimal
// Sheets surface so selection/isolation logic is unit-testable without
// Google. Ordinary tests never load the live path (dynamic import only).
import { liveFailureSummary } from './setup'

export const LIVE_TITLE_PREFIX = 'linq-live-'
export const LIVE_MARKER_KEY = 'linq.ts/live-run'
export const LIVE_CLEANUP_AFTER_MS = 24 * 60 * 60 * 1000
export const LIVE_SETUP_TIMEOUT_MS = 60_000
export const LIVE_TEARDOWN_TIMEOUT_MS = 60_000
export const LIVE_POLL_MS = 2_000

export interface LiveSheetsSurface {
	batchUpdate(spreadsheetId: string, requests: unknown[]): Promise<{ replies?: unknown[] }>
	spreadsheetsGet(spreadsheetId: string): Promise<{
		sheets?: { properties?: { sheetId?: number; title?: string }; tables?: unknown[] }[]
	}>
}

export function newRunId(
	now: number = Date.now(),
	rand: string = Math.random().toString(36).slice(2, 10)
): string {
	return `${now.toString(36)}-${rand}`
}

export function runWorksheetTitle(runId: string): string {
	return `${LIVE_TITLE_PREFIX}${runId}`
}

export function runMarkerValue(runId: string, createdAt: number): string {
	return `${LIVE_MARKER_KEY}=${runId}@${createdAt}`
}

function parseMarker(note: string | null | undefined): { runId: string; createdAt: number } | null {
	if (!note) return null
	const m = /^linq\.ts\/live-run=([A-Za-z0-9_-]+)@(\d+)$/.exec(note.trim())
	if (!m) return null
	return { runId: m[1], createdAt: Number(m[2]) }
}

export function isOwnedWorksheet(
	title: string,
	markerNote: string | null | undefined
): { runId: string; createdAt: number } | null {
	if (!title.startsWith(LIVE_TITLE_PREFIX)) return null
	return parseMarker(markerNote)
}

export interface LiveColumnDef {
	columnName: string
	columnType: 'TEXT' | 'NUMBER' | 'BOOLEAN' | 'DATE'
}

export function buildRunSetupRequests(
	worksheetTitle: string,
	tables: { tableName: string; columns: LiveColumnDef[]; rowCount: number }[]
): unknown[] {
	const requests: unknown[] = [{ addSheet: { properties: { title: worksheetTitle } } }]
	for (const t of tables) {
		requests.push({
			addTable: {
				table: {
					name: t.tableName,
					range: {
						startRowIndex: 0,
						endRowIndex: 1 + t.rowCount,
						startColumnIndex: 0,
						endColumnIndex: t.columns.length,
					},
					columnProperties: t.columns.map((c, i) => ({
						columnIndex: i,
						columnName: c.columnName,
						columnType: c.columnType,
					})),
				},
			},
		})
	}
	return requests
}

export function buildRunTeardownRequests(sheetId: number): unknown[] {
	return [{ deleteSheet: { sheetId } }]
}

export function selectExpiredOwnedWorksheets(
	sheets: { sheetId: number; title: string; markerNote?: string | null }[],
	now: number = Date.now(),
	afterMs: number = LIVE_CLEANUP_AFTER_MS
): { sheetId: number; title: string; runId: string }[] {
	const out: { sheetId: number; title: string; runId: string }[] = []
	for (const s of sheets) {
		const owned = isOwnedWorksheet(s.title, s.markerNote)
		if (!owned) continue
		if (!Number.isFinite(owned.createdAt)) continue
		if (now - owned.createdAt < afterMs) continue
		out.push({ sheetId: s.sheetId, title: s.title, runId: owned.runId })
	}
	return out
}

export async function withDeadline<T>(label: string, ms: number, op: () => Promise<T>): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | null = null
	try {
		return await Promise.race([
			op(),
			new Promise<T>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`${label} exceeded deadline of ${ms}ms`)), ms)
			}),
		])
	} finally {
		if (timer) clearTimeout(timer)
	}
}

export async function waitForTablesReady(
	surface: LiveSheetsSurface,
	spreadsheetId: string,
	expectedTableNames: string[],
	opts: { timeoutMs?: number; pollMs?: number } = {}
): Promise<void> {
	const timeoutMs = opts.timeoutMs ?? LIVE_SETUP_TIMEOUT_MS
	const pollMs = opts.pollMs ?? LIVE_POLL_MS
	const deadline = Date.now() + timeoutMs
	for (;;) {
		const meta = await surface.spreadsheetsGet(spreadsheetId)
		const names = new Set<string>()
		for (const s of meta.sheets ?? [])
			for (const t of s.tables ?? []) {
				const n = (t as { name?: unknown }).name
				if (typeof n === 'string') names.add(n)
			}
		if (expectedTableNames.every((n) => names.has(n))) return
		if (Date.now() >= deadline) {
			throw new Error(
				`setup: table metadata not visible within ${timeoutMs}ms ` +
					`(expected [${expectedTableNames.join(', ')}], saw [${[...names].join(', ')}]). ` +
					`Teardown will still attempt removal of the run worksheet.`
			)
		}
		await new Promise((r) => setTimeout(r, pollMs))
	}
}

export function teardownReport(
	runId: string,
	scenarioError: unknown,
	teardownError: unknown
): string {
	const parts = [`run ${runId}`]
	if (scenarioError) parts.push(`scenario FAILED: ${liveFailureSummary('scenario', scenarioError)}`)
	if (teardownError) parts.push(`teardown FAILED: ${liveFailureSummary('teardown', teardownError)}`)
	if (!scenarioError && !teardownError) parts.push('teardown ok')
	return parts.join(' | ')
}
