// `@linq.ts/google-sheets/coordination-server` — deployable Apps Script
// endpoint, setup, and trusted handlers (add-sheets-write-coordination).
//
// Deployment (explicit host action):
// 1. Create an Apps Script project bound to the spreadsheet (or a
//    standalone project with Sheets API access).
// 2. Paste the generated bundle (see `apps-script/` assets) or this
//    module's compiled output, set Script Properties:
//      LINQ_COORD_SPREADSHEETS=<comma-separated allowed spreadsheet ids>
//      LINQ_COORD_TABLES=<optional comma-separated allowed table names>
// 3. Deploy as a web app: execute as deploying user (USER_DEPLOYING),
//    access MYSELF (or DOMAIN for workspace apps) — an authenticated
//    principal only, never "anyone", script lock only.
// 4. Run `setupCoordination(...)` once from the script editor: it
//    provisions the receipt sheet (header + schema) used by
//    `SheetsCoordReceiptStore`.
//
// Apps Script `doPost` must return synchronously. `createAppsScriptDoPost`
// therefore dispatches through `SheetsCoordinator.handleSync`, which
// requires first-class synchronous seams (Apps Script services already
// are synchronous):
//   - `CoordSyncSheetsTransport`: getSpreadsheetMetadataSync,
//     readGridValuesSync, readByMetadataSync, findRowMetadataSync,
//     createRowMetadataSync, deleteRowMetadataSync
//   - `CoordSyncBatchTransport`: batchUpdateSync, readGridValuesBySheetIdSync
//   - a sync receipt store (`SheetsCoordReceiptStore` with
//     receiptSheetIdSync, or `MemoryCoordReceiptStore`)
// `createAppsScriptCoordinator` wires defaults when you pass `syncTransport`
// + a sync-capable `batch`; deployments missing any seam fail explicitly
// (UNSUPPORTED_WRITE) instead of guessing. The async `handle` remains
// the path for Node/serverless hosts.
//
// The endpoint accepts ONLY fixed allowlisted operations
// (validateCoordRequest) — no arbitrary script and no arbitrary Sheets
// requests from a browser. Client `sheets.atomicBatch` payloads carry no
// raw writes; only deployment-registered trusted handlers contribute
// cells/metadata, scoped to the allowlisted table. Principal
// verification is host-owned: the web app access setting decides who may
// call; spreadsheet/table allowlists decide what that principal may touch.

import {
	type CoordRequest,
	type CoordResponse,
	SHEETS_COORD_DEFAULT_LOCK_TIMEOUT_MS,
	SHEETS_RECEIPT_SHEET,
} from './coordination'
import {
	type CoordBatchTransport,
	type CoordSyncBatchTransport,
	type CoordSyncSheetsTransport,
	type CoordTrustedHandler,
	RECEIPT_SCHEMA_COLUMNS,
	SheetsCoordinator,
	type SheetsCoordinatorConfig,
	SheetsCoordReceiptStore,
} from './coordination-engine'
import { AppsScriptSheetsAdmissionStore, tryReserveSheetsAdmission } from './scheduling'
import type { SheetsTransport } from './types'

export type { SheetsCoordAdmission } from './coordination-engine'
export type { SheetsLedgerHost } from './scheduling'
export { AppsScriptSheetsAdmissionStore, tryReserveSheetsAdmission }

/** Apps Script LockService lock shape (script lock). */
export interface AppsScriptLock {
	tryLock(timeoutInMilliseconds: number): boolean
	releaseLock(): void
	hasLock(): boolean
	waitLock(timeoutInMilliseconds: number): void
}

/** Apps Script ContentService TextOutput shape. */
export interface AppsScriptTextOutput {
	setContent(content: string): AppsScriptTextOutput
	setMimeType(mimeType: string): AppsScriptTextOutput
}

/** Apps Script global surface this module needs (injected in tests). */
export interface AppsScriptHost {
	LockService: { getScriptLock(): AppsScriptLock }
	PropertiesService?: { getScriptProperties(): { getProperty(key: string): string | null } }
	ContentService?: {
		createTextOutput(content: string): AppsScriptTextOutput
		MimeType?: { JSON: string }
	}
	SpreadsheetApp?: { getActive(): unknown }
	Session?: {
		getActiveUser(): { getEmail(): string }
		getTemporaryActiveUserKey?(): string
	}
}

function host(): AppsScriptHost {
	const h =
		(globalThis as unknown as { AppsScriptHost?: AppsScriptHost }).AppsScriptHost ??
		(globalThis as unknown as AppsScriptHost)
	return h as AppsScriptHost
}

/** Read deployment config from Script Properties (host-owned). */
export function coordinationConfigFromProperties(props: {
	getProperty(key: string): string | null
}): { spreadsheetIds: string[]; tables: string[] } {
	const split = (v: string | null) =>
		v
			? v
					.split(',')
					.map((s) => s.trim())
					.filter(Boolean)
			: []
	return {
		spreadsheetIds: split(props.getProperty('LINQ_COORD_SPREADSHEETS')),
		tables: split(props.getProperty('LINQ_COORD_TABLES')),
	}
}

/**
 * Valid Apps Script project manifest fragment. Web-app access/executeAs
 * are deployment settings (Deploy dialog / appsscript.json `webapp` is
 * NOT a manifest field in the classic editor flow):
 * - executeAs: USER_DEPLOYING ("Execute as me")
 * - access: MYSELF (or DOMAIN for Workspace apps)
 * Ship `appsscript.json` with the `oauthScopes` below; choose the web-app
 * settings at deploy time. Never ANYONE / ANYONE_ANONYMOUS.
 */
export const COORDINATION_APPS_SCRIPT_MANIFEST = {
	timeZone: 'UTC',
	dependencies: {},
	oauthScopes: ['https://www.googleapis.com/auth/spreadsheets'],
} as const

/** Deployment instructions for the web-app settings (host-owned). */
export const COORDINATION_WEBAPP_DEPLOYMENT = {
	executeAs: 'USER_DEPLOYING',
	access: 'MYSELF',
	handler: 'doPost',
} as const

/**
 * Default receipt-sheet resolver: find the setup-provisioned receipt
 * sheet by title via synchronous discovery. `sheets` is the host's
 * spreadsheet accessor (SpreadsheetApp.getActiveById in Apps Script).
 */
export function receiptSheetIdResolverSync(input: {
	getSpreadsheet(id: string): { getSheetByName(title: string): { getSheetId(): number } | null }
}): (spreadsheetId: string) => number {
	return (spreadsheetId) => {
		const sheet = input.getSpreadsheet(spreadsheetId).getSheetByName(SHEETS_RECEIPT_SHEET)
		if (!sheet)
			throw new Error(
				`Receipt sheet '${SHEETS_RECEIPT_SHEET}' not found; run setupCoordination(...) once in the script editor.`
			)
		return sheet.getSheetId()
	}
}

/**
 * Adapt an authenticated Sheets transport + script lock into a coordinator
 * wired for the Apps Script host. Receipts default to the Sheets-backed
 * store on the setup-provisioned receipt sheet (durable across
 * invocations, written in the same native batch as business writes).
 * Pass `syncTransport` (+ sync-capable `batch`) to enable `handleSync`/
 * `doPost`; the receipt resolver defaults to title lookup when a
 * `getSpreadsheet` accessor is supplied via `spreadsheetAccessor`.
 */
export function createAppsScriptCoordinator(opts: {
	transport: SheetsTransport
	batch: CoordBatchTransport & Partial<CoordSyncBatchTransport>
	syncTransport?: CoordSyncSheetsTransport
	syncBatch?: CoordSyncBatchTransport
	host?: AppsScriptHost
	allowedSpreadsheetIds?: readonly string[]
	allowedTables?: readonly string[]
	lockTimeoutMs?: number
	handlers?: Readonly<Record<string, CoordTrustedHandler>>
	receiptSheetId?: (spreadsheetId: string) => Promise<number>
	receiptSheetIdSync?: (spreadsheetId: string) => number
	/** Optional shared quota admission (summary: see SheetsCoordinatorConfig.admission). */
	admission?: SheetsCoordinatorConfig['admission']
	resolveAuthorizationNamespace?: SheetsCoordinatorConfig['resolveAuthorizationNamespace']
	admissionCost?: number
	admissionPrincipalKey?: string
	admissionProjectKey?: string
	spreadsheetAccessor?: {
		getSpreadsheet(id: string): { getSheetByName(title: string): { getSheetId(): number } | null }
	}
}): SheetsCoordinator {
	const h = opts.host ?? host()
	const fromProps = h.PropertiesService
		? coordinationConfigFromProperties(h.PropertiesService.getScriptProperties())
		: { spreadsheetIds: [] as string[], tables: [] as string[] }
	const syncBatch: CoordSyncBatchTransport =
		opts.syncBatch ?? (opts.batch as CoordSyncBatchTransport)
	const receiptSheetIdSync =
		opts.receiptSheetIdSync ??
		(opts.spreadsheetAccessor ? receiptSheetIdResolverSync(opts.spreadsheetAccessor) : undefined)
	const receiptSheetId =
		opts.receiptSheetId ??
		(receiptSheetIdSync
			? async (id: string) => receiptSheetIdSync(id)
			: async () => {
					throw new Error(
						'No receipt sheet resolver configured; pass receiptSheetId/receiptSheetIdSync or spreadsheetAccessor (see receiptSheetIdResolverSync).'
					)
				})
	const scriptLock = h.LockService.getScriptLock()
	// A deployment that passes the shared admission store without a lock gets
	// the same script lock automatically (atomic ledger update + business lock).
	const attach = (
		opts.admission as { attachLedgerLock?: (lock: AppsScriptLock) => void } | undefined
	)?.attachLedgerLock
	if (attach) attach.call(opts.admission, scriptLock)
	const cfg: SheetsCoordinatorConfig = {
		resolveAuthorizationNamespace:
			opts.resolveAuthorizationNamespace ??
			(h.Session
				? () =>
						h.Session?.getTemporaryActiveUserKey?.() ||
						h.Session?.getActiveUser().getEmail() ||
						null
				: undefined),
		transport: opts.transport,
		batch: opts.batch,
		syncTransport: opts.syncTransport,
		syncBatch,
		handlers: opts.handlers,
		lock: scriptLock,
		allowedSpreadsheetIds: opts.allowedSpreadsheetIds?.length
			? opts.allowedSpreadsheetIds
			: fromProps.spreadsheetIds,
		allowedTables: opts.allowedTables?.length ? opts.allowedTables : fromProps.tables,
		lockTimeoutMs: opts.lockTimeoutMs ?? SHEETS_COORD_DEFAULT_LOCK_TIMEOUT_MS,
		admission: opts.admission,
		admissionCost: opts.admissionCost,
		admissionPrincipalKey: opts.admissionPrincipalKey,
		admissionProjectKey: opts.admissionProjectKey,
		receipts: new SheetsCoordReceiptStore({
			transport: opts.transport,
			batch: opts.batch as CoordBatchTransport & CoordSyncBatchTransport,
			receiptSheetId,
			receiptSheetIdSync,
		}),
	}
	return new SheetsCoordinator(cfg)
}

/** Mutable/immutable TextOutput adapter over an injected ContentService. */
function textOutput(hostObj: AppsScriptHost, payload: CoordResponse): AppsScriptTextOutput {
	const json = JSON.stringify(payload)
	if (hostObj.ContentService?.createTextOutput) {
		const out = hostObj.ContentService.createTextOutput(json)
		if (hostObj.ContentService.MimeType?.JSON) out.setMimeType(hostObj.ContentService.MimeType.JSON)
		return out
	}
	// Test/Node fallback with the same shape.
	let content = json
	const out: AppsScriptTextOutput = {
		setContent(c: string) {
			content = c
			return out
		},
		setMimeType(_m: string) {
			return out
		},
	}
	Object.defineProperty(out, 'content', { get: () => content })
	return out
}

/**
 * Apps Script `doPost(e)` handler: parse, dispatch SYNCHRONOUSLY via
 * `handleSync`, serialize as JSON TextOutput. Fixed operations only;
 * credentials never appear in responses. Returns a real TextOutput.
 */
export function createAppsScriptDoPost(
	coordinator: SheetsCoordinator,
	opts?: { host?: AppsScriptHost }
): (e: { postData?: { contents?: string } }) => AppsScriptTextOutput {
	const h = opts?.host ?? host()
	return (e) => {
		let request: CoordRequest
		try {
			const raw = e?.postData?.contents
			if (!raw) throw new Error('missing postData')
			request = JSON.parse(raw) as CoordRequest
		} catch {
			return textOutput(h, {
				version: 1,
				requestId: '',
				outcome: 'unsupported',
				message: 'Malformed coordinator request body.',
			})
		}
		const payload = coordinator.handleSync(request)
		const out = textOutput(h, payload)
		// Structured quota deferral also surfaces as a bounded HTTP hint for
		// hosts that wrap doPost in HTTP (Apps Script TextOutput has no
		// headers; the JSON body carries retryAfterMs/quotaScope).
		if (payload.outcome === 'quota-deferred') {
			try {
				;(out as unknown as { _quotaDeferred?: unknown })._quotaDeferred = {
					retryAfterMs: payload.retryAfterMs,
					quotaScope: payload.quotaScope,
				}
			} catch {
				/* advisory metadata only */
			}
		}
		return out
	}
}

/**
 * One-time setup: provision the receipt sheet with its header/schema.
 * Idempotent. Returns the receipt sheet title (or an explicit error).
 */
export function setupCoordinationReceipts(input: {
	ensureSheet(title: string, headers: readonly string[]): string
}): string {
	return input.ensureSheet(SHEETS_RECEIPT_SHEET, [...RECEIPT_SCHEMA_COLUMNS])
}

/** Setup entry for the script editor (`setupCoordination`). */
export function setupCoordination(input: {
	ensureSheet(title: string, headers: readonly string[]): string
}): string {
	return setupCoordinationReceipts(input)
}
