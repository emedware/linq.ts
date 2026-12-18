// Coordinator engine: executes whole operations server-side under one
// script lock. Preflight reads, identity/formula validation, mutation
// planning, and result capture all run inside the critical section.
//
// Mutation shapes:
// - insert: ONE native batchUpdate carrying appendCells + developer
//   metadata creations + the durable receipt (append row indexes are
//   computed from the table grid end under the same lock).
// - update/delete: metadata-addressed sparse writes (metadata rowIndex
//   is the addressing authority) collected into ONE native batchUpdate
//   + receipt; logical delete also tombstones row metadata.
// - prepareTable: metadata lifecycle multi-call via transport (its
//   mutations happen during planning, so prepare plan failures are
//   reconciliation-required, never definite); receipts recorded after.
// - atomicBatch: deployment-registered trusted handlers only (client
//   payloads carry no raw writes) + receipt in ONE native batchUpdate.
//   Oversized/unsupported plans reject before mutation.

import type {
	CoordAtomicBatch,
	CoordReceipt,
	CoordRequest,
	CoordResponse,
	CoordStatusInfo,
	CoordWriteCommand,
} from './coordination'
import {
	coordRequestFingerprint,
	coordStatusCells,
	SHEETS_COORD_MAX_BATCH_CELLS,
	SHEETS_COORD_MAX_BATCH_REQUESTS,
	SHEETS_RECEIPT_METADATA_KEY,
	SHEETS_RECEIPT_TTL_MS,
	SheetsCoordinationError,
	validateCoordCommand,
	validateCoordRequest,
} from './coordination'
import { evaluateCoordMatchExpr, evaluateCoordPatchExpr } from './coordination-expr'
import { buildSparseUpdate, resolveTargets, verifyKeyStillMatches } from './cud'
import { decodeCell } from './decode'
import type { DiscoveryCache } from './discovery'
import { resolveTable } from './discovery'
import { SheetsError } from './errors'
import type { SheetsAdmissionStore, SheetsCallBudget, SheetsRequestKind } from './scheduling'
import {
	chargeSheetsCall,
	createSheetsCallBudget,
	releaseSheetsCallBudget,
	tryReserveSheetsAdmission,
	withSheetsCallAdmission,
} from './scheduling'

/** Quota admission seam for the coordinator (scheduling task 4.1/4.2).
 * `tryReserve` is synchronous and short; no quota wait ever holds the
 * business lock. Abandoned reservations expire conservatively with the
 * sliding window. */
export interface SheetsCoordAdmission {
	tryReserve(req: { kind: SheetsRequestKind; cost: number; spreadsheetId: string }): {
		ok: boolean
		retryAfterMs: number
		scope?: string
	}
}

import { keyString, prepareTable as prepareTableImpl, validateKeys, validateRowKeys } from './keys'
import { fetchTableRows } from './source'
import type { SheetsCell, SheetsTableMeta, SheetsTransport } from './types'
import { SHEETS_ROW_METADATA_KEY } from './types'

/** Injected script lock (Apps Script LockService shape). */
export interface CoordScriptLock {
	tryLock(timeoutMs: number): boolean
	releaseLock(): void
	hasLock(): boolean
	waitLock?(timeoutMs: number): void
}

/** One native Sheets API request inside a spreadsheets.batchUpdate call. */
export interface CoordNativeRequest {
	[kind: string]: unknown
}

/**
 * Native batch transport: the server-only half of SheetsTransport.
 * Implementing it lets the engine commit business writes + companion
 * changes + the durable receipt in ONE native batch request. Apps Script
 * adapts SpreadsheetApp/Sheets API; tests use the fake coordinator.
 */
export interface CoordBatchTransport {
	/** Apply requests atomically; throws on any invalid member (nothing applies). */
	batchUpdate(spreadsheetId: string, requests: CoordNativeRequest[]): Promise<unknown>
	/** Grid values for a computed row window (receipt sheet reads). */
	readGridValuesBySheetId?(
		spreadsheetId: string,
		sheetId: number,
		startRowIndex: number,
		endRowIndex: number,
		startColumnIndex: number,
		endColumnIndex: number
	): Promise<{ values: SheetsCell[][] }>
	/**
	 * Optional synchronous batch (Apps Script doPost path). Required when
	 * the coordinator is driven via `handleSync`.
	 */
	batchUpdateSync?(spreadsheetId: string, requests: CoordNativeRequest[]): unknown
}

/**
 * Synchronous Sheets transport seams for the Apps Script `doPost` path.
 * Apps Script services (SpreadsheetApp/UrlFetch) are synchronous, so a
 * deployment supplies these; `handleSync` requires them and fails
 * explicitly (never guesses) when absent. Discovery/grid/metadata reads
 * must return values directly — no promises.
 */
export interface CoordSyncSheetsTransport {
	getSpreadsheetMetadataSync(spreadsheetId: string): { tables: SheetsTableMeta[] }
	readGridValuesSync(
		spreadsheetId: string,
		range: SheetsTableMeta['gridRange']
	): { values: SheetsCell[][] }
	readByMetadataSync(
		spreadsheetId: string,
		metadataIds: readonly number[]
	): { rows: { metadataId: number; cells: SheetsCell[]; rowIndex: number }[] }
	findRowMetadataSync(
		spreadsheetId: string,
		key: string,
		values: readonly string[]
	): { metadataId: number; key: string; value: string; rowIndex: number }[]
	createRowMetadataSync(
		spreadsheetId: string,
		entries: { rowIndex: number; sheetId: number; value: string }[]
	): { ids: number[] }
	deleteRowMetadataSync(spreadsheetId: string, metadataIds: readonly number[]): void
}

/** Synchronous native batch transport for the Apps Script path. */
export interface CoordSyncBatchTransport {
	batchUpdateSync(spreadsheetId: string, requests: CoordNativeRequest[]): unknown
	readGridValuesBySheetIdSync(
		spreadsheetId: string,
		sheetId: number,
		startRowIndex: number,
		endRowIndex: number,
		startColumnIndex: number,
		endColumnIndex: number
	): { values: SheetsCell[][] }
}

/** Advisory status-range sink. Display only — never consulted for ownership. */
export interface CoordStatusSink {
	writeCells(cells: string[]): void
	clearMatching(operationId: string): void
	readCells?(): string[]
}

/** Server configuration for the coordinator endpoint. */
export interface SheetsCoordinatorConfig {
	/** Resolve the caller from trusted host context. Omit for single-principal hosts. */
	resolveAuthorizationNamespace?: () => string | null
	transport: SheetsTransport
	batch: CoordBatchTransport
	lock: CoordScriptLock
	/** Allowlisted spreadsheet ids this deployment serves. */
	allowedSpreadsheetIds: readonly string[]
	/** Optional allowlisted table names (empty = any discovered table). */
	allowedTables?: readonly string[]
	/** Bounded lock wait in ms. Default 30000. */
	lockTimeoutMs?: number
	/** Receipt retention ms. Default 24h. */
	receiptTtlMs?: number
	/** Optional advisory status sink (display only). */
	status?: CoordStatusSink
	/** Receipt store; default in-memory map behind setup sheet (see server entry). */
	receipts?: CoordReceiptStore
	/** Trusted atomic-batch handlers by operation name (deployment-time registration). */
	handlers?: Readonly<Record<string, CoordTrustedHandler>>
	/** Synchronous seams required by `handleSync` (Apps Script doPost). */
	syncTransport?: CoordSyncSheetsTransport
	syncBatch?: CoordSyncBatchTransport
	now?: () => number
	makeOperationId?: () => string
	/** Optional pre-lock quota admission (shared store across invocations).
	 * Every actual Google call is accounted against reservations; when the
	 * configured bound is insufficient the operation defers before mutation
	 * (async: bounded wait outside the lock; sync: structured deferral). */
	admission?: SheetsCoordAdmission | SheetsAdmissionStore
	/** Conservative per-operation request budget (preflight + commit +
	 * receipt + result capture + status). Default 8. */
	admissionCost?: number
	/** Effective-principal quota key (host-supplied, non-secret). A script
	 * running as its owner shares the owner principal across POVs. */
	admissionPrincipalKey?: string
	/** Project quota key (host-supplied, non-secret). */
	admissionProjectKey?: string
}

/** Operation-scoped receipt lookup + planner sharing ONE receipt-sheet scan. */
export interface CoordReceiptOperationView {
	existing: CoordReceipt | null
	/** Native requests to append the receipt from the same scanned snapshot (empty on replay). */
	planReceipt(receipt: CoordReceipt): CoordNativeRequest[]
}

/** Durable receipt persistence seam (lookup + fingerprint validation under lock). */
export interface CoordReceiptStore {
	get(spreadsheetId: string, requestId: string): Promise<CoordReceipt | null>
	/**
	 * Render the receipt as native batch requests so it commits atomically
	 * with the business writes. Called under the lock before dispatch;
	 * the returned requests join the same native batchUpdate. A store that
	 * cannot plan durably MUST throw — the engine surfaces that as
	 * indeterminate (never silently ok without a receipt).
	 */
	planReceipt(spreadsheetId: string, receipt: CoordReceipt): Promise<CoordNativeRequest[]>
	/** Persist after a successful native batch (memory store / fallback). */
	put(receipt: CoordReceipt): Promise<void>
	/** Drop any cached scan state. Called by the engine when a batch outcome is uncertain — stores MUST NOT record a receipt here. */
	invalidate?(spreadsheetId: string): void
	/**
	 * Operation-scoped lookup + planner sharing ONE scan (one receipt-sheet
	 * read per operation). The view lives for this operation only and is
	 * never cached across operations, so another instance's commits are
	 * always observed. Falls back to get()+planReceipt() when absent.
	 */
	lookupAndPlan?(spreadsheetId: string, requestId: string): Promise<CoordReceiptOperationView>
}

/** Synchronous receipt store for the Apps Script doPost path. */
export interface CoordSyncReceiptStore {
	getSync(spreadsheetId: string, requestId: string): CoordReceipt | null
	planReceiptSync(spreadsheetId: string, receipt: CoordReceipt): CoordNativeRequest[]
	putSync(receipt: CoordReceipt): void
	invalidateSync?(spreadsheetId: string): void
	lookupAndPlanSync?(spreadsheetId: string, requestId: string): CoordReceiptOperationView
}

/** Receipt record addressing on the receipt sheet (schema in `RECEIPT_SCHEMA_COLUMNS`). */
/** Maximum receipt-sheet rows scanned per operation. Expired receipts are pruned by maintenance (pruneExpiredReceipts); beyond this bound, setup must rotate/clear the receipt sheet. */
export const SHEETS_RECEIPT_SCAN_LIMIT = 10_000

export const RECEIPT_SCHEMA_COLUMNS = [
	'requestId',
	'fingerprint',
	'outcome',
	'affected',
	'createdAt',
	'expiresAt',
	'payloadJson',
] as const

function receiptToCells(receipt: CoordReceipt): string[] {
	return [
		receipt.requestId,
		receipt.fingerprint,
		receipt.outcome,
		receipt.affected === undefined ? '' : String(receipt.affected),
		String(receipt.createdAt),
		String(receipt.expiresAt),
		JSON.stringify({
			rows: receipt.rows ?? null,
			prepared: receipt.prepared ?? null,
			skipped: receipt.skipped ?? null,
			reconciled: receipt.reconciled ?? null,
			authorizationNamespace: receipt.authorizationNamespace ?? null,
		}),
	]
}

function cellsToReceipt(cells: unknown[]): CoordReceipt | null {
	const c = cells.map((v) => (v === null || v === undefined ? '' : String(v)))
	if (!c[0]) return null
	let extra: {
		rows?: Record<string, unknown>[] | null
		prepared?: number | null
		skipped?: number | null
		reconciled?: number | null
		authorizationNamespace?: string | null
	} = {}
	try {
		extra = JSON.parse(c[6] || '{}')
	} catch {
		extra = {}
	}
	return {
		requestId: c[0],
		fingerprint: c[1],
		outcome: c[2] === 'ok' ? 'ok' : 'definitely-failed',
		affected: c[3] === '' ? undefined : Number(c[3]),
		createdAt: Number(c[4] || 0),
		expiresAt: Number(c[5] || 0),
		rows: extra.rows ?? undefined,
		prepared: extra.prepared ?? undefined,
		skipped: extra.skipped ?? undefined,
		reconciled: extra.reconciled ?? undefined,
		authorizationNamespace: extra.authorizationNamespace ?? undefined,
	}
}

function publicReceipt(receipt: CoordReceipt | null): CoordReceipt | null {
	if (!receipt) return null
	const { authorizationNamespace: _, ...result } = receipt
	return result
}

/**
 * Sheets-backed receipt store: receipts live on the setup-provisioned
 * receipt sheet and are written in the SAME native batch as the business
 * writes (planReceipt). One receipt-sheet read per operation serves both
 * lookup and next-row planning (lookupAndPlan). Survives Apps Script
 * invocation boundaries (unlike a memory map). Construction FAILS FAST
 * when the read seam or sheet resolver is missing — never silently
 * disables dedup or overwrites row 1.
 */
export class SheetsCoordReceiptStore implements CoordReceiptStore, CoordSyncReceiptStore {
	private sheetIdBySpreadsheet = new Map<string, number>()
	private maxScanRows: number
	constructor(
		private opts: {
			transport?: SheetsTransport
			batch: CoordBatchTransport & Partial<CoordSyncBatchTransport>
			receiptSheetId: (spreadsheetId: string) => Promise<number>
			receiptSheetIdSync?: (spreadsheetId: string) => number
			/** Receipt-sheet scan window in rows (default SHEETS_RECEIPT_SCAN_LIMIT). */
			maxScanRows?: number
		}
	) {
		if (typeof opts.batch.readGridValuesBySheetId !== 'function')
			throw new Error(
				'SheetsCoordReceiptStore requires batch.readGridValuesBySheetId (receipt dedup reads); refusing to silently disable dedup.'
			)
		// readGridValuesBySheetIdSync is validated lazily on first sync use
		// (scanOnceSync/lookupAndPlanSync) so async-only hosts never need sync seams.
		if (typeof opts.receiptSheetId !== 'function')
			throw new Error(
				'SheetsCoordReceiptStore requires a receiptSheetId resolver (see setupCoordination / receiptSheetIdResolver).'
			)
		this.maxScanRows = opts.maxScanRows ?? SHEETS_RECEIPT_SCAN_LIMIT
		if (!Number.isInteger(this.maxScanRows) || this.maxScanRows < 2)
			throw new Error('SheetsCoordReceiptStore maxScanRows must be an integer >= 2.')
	}
	private async sheetId(spreadsheetId: string): Promise<number> {
		const cached = this.sheetIdBySpreadsheet.get(spreadsheetId)
		if (cached !== undefined) return cached
		const id = await this.opts.receiptSheetId(spreadsheetId)
		this.sheetIdBySpreadsheet.set(spreadsheetId, id)
		return id
	}
	private sheetIdSync(spreadsheetId: string): number {
		const cached = this.sheetIdBySpreadsheet.get(spreadsheetId)
		if (cached !== undefined) return cached
		if (!this.opts.receiptSheetIdSync)
			throw new Error('SheetsCoordReceiptStore sync path requires receiptSheetIdSync resolver.')
		const id = this.opts.receiptSheetIdSync(spreadsheetId)
		this.sheetIdBySpreadsheet.set(spreadsheetId, id)
		return id
	}
	/**
	 * One scan: returns { existing receipt if present, next free data row }.
	 * Refuses to plan when the scan window is full and no receipt matched —
	 * otherwise the next write would overwrite the last scanned row and later
	 * lookups would silently miss it (dedup would fail).
	 */
	private scan(
		values: SheetsCell[][],
		requestId: string
	): { existing: CoordReceipt | null; nextRow: number } {
		let existing: CoordReceipt | null = null
		let nextRow = 1
		values.forEach((row, idx) => {
			const receipt = cellsToReceipt(row.map((c) => c.effectiveValue ?? c.formattedValue))
			if (receipt?.requestId) {
				if (receipt.requestId === requestId) existing = receipt
				nextRow = Math.max(nextRow, idx + 1)
			}
		})
		if (!existing && nextRow >= this.maxScanRows)
			throw new Error(
				`Receipt sheet scan window (${this.maxScanRows} rows) is full and requestId '${requestId}' was not found; prune expired receipts (pruneExpiredReceiptRequests) or rotate the receipt sheet before more coordinated writes.`
			)
		return { existing, nextRow }
	}
	private receiptRequests(
		sheetId: number,
		nextRow: number,
		receipt: CoordReceipt
	): CoordNativeRequest[] {
		return [
			gridRangeRequest(sheetId, nextRow, nextRow + 1, 0, RECEIPT_SCHEMA_COLUMNS.length, [
				receiptToCells(receipt),
			]),
			{
				createDeveloperMetadata: {
					developerMetadata: {
						metadataKey: SHEETS_RECEIPT_METADATA_KEY,
						metadataValue: receipt.requestId,
						location: { row: nextRow + 1, sheetId },
						visibility: 'DOCUMENT',
					},
				},
			},
		]
	}
	async get(spreadsheetId: string, requestId: string): Promise<CoordReceipt | null> {
		return this.scan(await this.scanOnce(spreadsheetId), requestId).existing
	}
	async lookupAndPlan(
		spreadsheetId: string,
		requestId: string
	): Promise<CoordReceiptOperationView> {
		const sheetId = await this.sheetId(spreadsheetId)
		const grid = await this.opts.batch.readGridValuesBySheetId!(
			spreadsheetId,
			sheetId,
			0,
			this.maxScanRows,
			0,
			RECEIPT_SCHEMA_COLUMNS.length
		)
		const { existing, nextRow } = this.scan(grid.values, requestId)
		return {
			existing,
			// Captured snapshot: same operation only, never reused across operations.
			planReceipt: (receipt) => (existing ? [] : this.receiptRequests(sheetId, nextRow, receipt)),
		}
	}
	/** Fresh scan every call — never cached across operations (another instance may have committed). The engine does one lookupAndPlan scan per operation. */
	private async scanOnce(spreadsheetId: string): Promise<SheetsCell[][]> {
		const sheetId = await this.sheetId(spreadsheetId)
		const grid = await this.opts.batch.readGridValuesBySheetId!(
			spreadsheetId,
			sheetId,
			0,
			this.maxScanRows,
			0,
			RECEIPT_SCHEMA_COLUMNS.length
		)
		return grid.values
	}
	async planReceipt(spreadsheetId: string, receipt: CoordReceipt): Promise<CoordNativeRequest[]> {
		const sheetId = await this.sheetId(spreadsheetId)
		const { existing, nextRow } = this.scan(await this.scanOnce(spreadsheetId), receipt.requestId)
		return existing ? [] : this.receiptRequests(sheetId, nextRow, receipt)
	}
	async put(_receipt: CoordReceipt): Promise<void> {
		// Sheets-backed persistence happened in planReceipt's native batch; nothing else to store.
	}
	invalidate(_spreadsheetId: string): void {
		// No cross-operation cache exists (every lookup rescans), so invalidation is a no-op by construction.
	}
	private scanOnceSync(spreadsheetId: string): SheetsCell[][] {
		if (typeof this.opts.batch.readGridValuesBySheetIdSync !== 'function')
			throw new Error(
				'SheetsCoordReceiptStore sync path requires batch.readGridValuesBySheetIdSync.'
			)
		const sheetId = this.sheetIdSync(spreadsheetId)
		const grid = this.opts.batch.readGridValuesBySheetIdSync(
			spreadsheetId,
			sheetId,
			0,
			this.maxScanRows,
			0,
			RECEIPT_SCHEMA_COLUMNS.length
		)
		return grid.values
	}
	getSync(spreadsheetId: string, requestId: string): CoordReceipt | null {
		return this.scan(this.scanOnceSync(spreadsheetId), requestId).existing
	}
	lookupAndPlanSync(spreadsheetId: string, requestId: string): CoordReceiptOperationView {
		if (typeof this.opts.batch.readGridValuesBySheetIdSync !== 'function')
			throw new Error(
				'SheetsCoordReceiptStore sync path requires batch.readGridValuesBySheetIdSync.'
			)
		const sheetId = this.sheetIdSync(spreadsheetId)
		const grid = this.opts.batch.readGridValuesBySheetIdSync(
			spreadsheetId,
			sheetId,
			0,
			this.maxScanRows,
			0,
			RECEIPT_SCHEMA_COLUMNS.length
		)
		const { existing, nextRow } = this.scan(grid.values, requestId)
		return {
			existing,
			planReceipt: (receipt) => (existing ? [] : this.receiptRequests(sheetId, nextRow, receipt)),
		}
	}
	planReceiptSync(spreadsheetId: string, receipt: CoordReceipt): CoordNativeRequest[] {
		const sheetId = this.sheetIdSync(spreadsheetId)
		const { existing, nextRow } = this.scan(this.scanOnceSync(spreadsheetId), receipt.requestId)
		return existing ? [] : this.receiptRequests(sheetId, nextRow, receipt)
	}
	putSync(_receipt: CoordReceipt): void {}
	invalidateSync(_spreadsheetId: string): void {}
}

/** Trusted server handler contributing companion changes to the same batch. */
export interface CoordTrustedHandler {
	plan(input: { request: CoordRequest; ctx: CoordExecutionContext }): Promise<{
		cells?: CoordAtomicBatch['cells']
		metadata?: CoordAtomicBatch['metadata']
		companion?: CoordAtomicBatch['companion']
	}>
}

/** Scoped execution context: nested work reuses the enclosing critical section. */
export interface CoordExecutionContext {
	authorizationNamespace: string
	request: CoordRequest
	operationId: string
	writeStatus(info: CoordStatusInfo): void
	clearStatus(): void
	/** Per-operation call budget when admission is configured (task 4.2):
	 * transport/batch seams charge it per actual Google request. */
	budget?: SheetsCallBudget
	transport?: SheetsTransport
	batch?: CoordBatchTransport
	syncTransport?: CoordSyncSheetsTransport
	syncBatch?: CoordSyncBatchTransport
}

/** In-memory receipt store (tests / single-process deployments). */
export class MemoryCoordReceiptStore implements CoordReceiptStore, CoordSyncReceiptStore {
	private map = new Map<string, CoordReceipt>()
	async get(_spreadsheetId: string, requestId: string): Promise<CoordReceipt | null> {
		return this.map.get(requestId) ?? null
	}
	getSync(_spreadsheetId: string, requestId: string): CoordReceipt | null {
		return this.map.get(requestId) ?? null
	}
	async lookupAndPlan(
		_spreadsheetId: string,
		requestId: string
	): Promise<CoordReceiptOperationView> {
		const existing = this.map.get(requestId) ?? null
		return { existing, planReceipt: () => [] }
	}
	lookupAndPlanSync(_spreadsheetId: string, requestId: string): CoordReceiptOperationView {
		const existing = this.map.get(requestId) ?? null
		return { existing, planReceipt: () => [] }
	}
	async planReceipt(_spreadsheetId: string, _receipt: CoordReceipt): Promise<CoordNativeRequest[]> {
		return []
	}
	planReceiptSync(_spreadsheetId: string, _receipt: CoordReceipt): CoordNativeRequest[] {
		return []
	}
	putSync(receipt: CoordReceipt): void {
		this.map.set(receipt.requestId, receipt)
	}
	async put(receipt: CoordReceipt): Promise<void> {
		this.map.set(receipt.requestId, receipt)
	}
	invalidate(_spreadsheetId: string): void {
		// Deliberately NOT put(): invalidation must never record a receipt for an uncertain batch.
	}
	invalidateSync(_spreadsheetId: string): void {}
	seed(receipt: CoordReceipt): void {
		this.map.set(receipt.requestId, receipt)
	}
}

function gridRangeRequest(
	sheetId: number,
	startRowIndex: number,
	endRowIndex: number,
	startColumnIndex: number,
	endColumnIndex: number,
	values: unknown[][]
): CoordNativeRequest {
	return {
		updateCells: {
			range: { sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex },
			rows: values.map((row) => ({
				values: row.map((v) => toUserEntered(v)),
			})),
			fields: 'userEnteredValue',
		},
	}
}

function toUserEntered(v: unknown): Record<string, unknown> {
	// Native semantics: a cell with no userEnteredValue is left untouched
	// (sparse keep); an explicit '' string clears only that cell.
	if (v === null || v === undefined) return {}
	if (typeof v === 'number') return { userEnteredValue: { numberValue: v } }
	if (typeof v === 'boolean') return { userEnteredValue: { boolValue: v } }
	return { userEnteredValue: { stringValue: String(v) } }
}

interface PlannedWrite {
	requests: CoordNativeRequest[]
	affected: number
	rows?: Record<string, unknown>[]
	prepared?: number
	skipped?: number
	reconciled?: number
}

/**
 * Server-owned coordinator. `handle` is the single entry: authorize scope,
 * acquire the bounded script lock, run the whole critical section, and
 * release in `finally` on EVERY path. Nested handler work receives the
 * scoped context and never re-acquires the lock.
 */
export class SheetsCoordinator {
	private cache: DiscoveryCache
	private cfg: SheetsCoordinatorConfig
	constructor(cfg: SheetsCoordinatorConfig) {
		this.cfg = cfg
		this.cache = { tables: new Map(), fetchedAt: 0 }
		if (!cfg.receipts) this.cfg = { ...cfg, receipts: new MemoryCoordReceiptStore() }
	}
	private now(): number {
		return this.cfg.now ? this.cfg.now() : Date.now()
	}
	private lockTimeout(): number {
		return this.cfg.lockTimeoutMs ?? 30_000
	}
	private receiptTtl(): number {
		return this.cfg.receiptTtlMs ?? SHEETS_RECEIPT_TTL_MS
	}
	private admissionStore(): SheetsAdmissionStore | null {
		const adm = this.cfg.admission
		if (!adm) return null
		return (adm as SheetsAdmissionStore).reserve ? (adm as SheetsAdmissionStore) : null
	}
	private deferralResponse(
		request: CoordRequest,
		r: { retryAfterMs: number; scope?: string; reservationId?: string }
	): CoordResponse {
		return {
			version: 1,
			requestId: request.requestId,
			outcome: 'quota-deferred',
			message: 'Coordinator quota deferred before mutation; retry after the supplied delay.',
			retryable: true,
			retryAfterMs: r.retryAfterMs,
			quotaScope: r.scope,
		}
	}
	/** Wrap transport/batch seams so every actual Google call charges the
	 * operation budget inside the critical section (task 4.2). Works for
	 * plain admission stores and custom `tryReserve` seams alike (the budget
	 * is validated locally, never by touching the shared ledger under lock). */
	private wrapSeams(ctx: CoordExecutionContext): void {
		if (!ctx.budget) return
		const charge = (kind: SheetsRequestKind) =>
			chargeSheetsCall(
				this.admissionStore(),
				ctx.budget as SheetsCallBudget,
				this.now(),
				undefined,
				kind
			)
		ctx.transport = withSheetsCallAdmission(this.cfg.transport, charge)
		if (this.cfg.syncTransport) {
			const base = this.cfg.syncTransport
			const st = Object.create(base) as CoordSyncSheetsTransport
			const wrapSync = <K extends keyof CoordSyncSheetsTransport>(
				name: K,
				kind: SheetsRequestKind
			) => {
				const orig = base[name] as (...args: unknown[]) => unknown
				if (typeof orig !== 'function') return
				;(st as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
					charge(kind)
					return orig.apply(base, args)
				}
			}
			for (const name of [
				'getSpreadsheetMetadataSync',
				'readGridValuesSync',
				'readByMetadataSync',
				'findRowMetadataSync',
			] as const)
				wrapSync(name, 'read')
			for (const name of ['createRowMetadataSync', 'deleteRowMetadataSync'] as const)
				wrapSync(name, 'write')
			ctx.syncTransport = st
		}
		const origBatch = this.cfg.batch
		const batch = Object.create(origBatch) as CoordBatchTransport
		batch.batchUpdate = async (sid: string, reqs: CoordNativeRequest[]) => {
			charge('write')
			return origBatch.batchUpdate(sid, reqs)
		}
		if (typeof origBatch.readGridValuesBySheetId === 'function') {
			const origRead = origBatch.readGridValuesBySheetId
			batch.readGridValuesBySheetId = (...args) => {
				charge('read')
				return origRead.apply(origBatch, args)
			}
		}
		if (typeof origBatch.batchUpdateSync === 'function') {
			const origSync = origBatch.batchUpdateSync
			batch.batchUpdateSync = (sid: string, reqs: CoordNativeRequest[]) => {
				charge('write')
				return origSync.apply(origBatch, [sid, reqs])
			}
		}
		ctx.batch = batch
		const syncBatchSource: CoordSyncBatchTransport | undefined =
			this.cfg.syncBatch ??
			(typeof origBatch.batchUpdateSync === 'function' &&
			typeof (origBatch as unknown as Partial<CoordSyncBatchTransport>)
				.readGridValuesBySheetIdSync === 'function'
				? (origBatch as unknown as CoordSyncBatchTransport)
				: undefined)
		if (syncBatchSource) {
			const sb = Object.create(syncBatchSource) as CoordSyncBatchTransport
			const origSyncBatch = syncBatchSource.batchUpdateSync
			sb.batchUpdateSync = (sid: string, reqs: CoordNativeRequest[]) => {
				charge('write')
				return origSyncBatch.call(syncBatchSource, sid, reqs)
			}
			const origSyncRead = syncBatchSource.readGridValuesBySheetIdSync
			if (typeof origSyncRead === 'function') {
				sb.readGridValuesBySheetIdSync = (...args) => {
					charge('read')
					return origSyncRead.apply(syncBatchSource, args)
				}
			}
			ctx.syncBatch = sb
		}
	}
	/** Atomic admission: reserve under the ledger lock when the store
	 * provides one (concurrent invocations serialize; the business lock is
	 * separate and released again before any wait). Returns null = admitted
	 * (budget attached to ctx by the caller), or a deferral response. */
	private reserveLocked(request: CoordRequest): {
		deferred: CoordResponse | null
		budget: SheetsCallBudget | null
	} {
		const adm = this.cfg.admission
		if (!adm) return { deferred: null, budget: null }
		const cost = this.cfg.admissionCost ?? 8
		// Independent per-kind reservations (3.1): a write operation needs
		// read capacity for receipt lookup/preflight AND write capacity for
		// the commit. Each kind is reserved under the shared admission
		// before the business lock; exhausting either defers the whole
		// operation pre-mutation (no business lock held, no stale plan).
		// Receipt queries are read-only.
		const kinds: SheetsRequestKind[] =
			request.operation === 'sheets.receiptQuery' ? ['read'] : ['read', 'write']
		const reservedByKind: Record<SheetsRequestKind, number> = { read: 0, write: 0 }
		const reservationIds: Partial<Record<SheetsRequestKind, string>> = {}
		const store = this.admissionStore()
		const withLock = (adm as { withLedgerLock?: unknown }).withLedgerLock as
			| (<T>(fn: () => T) => T)
			| undefined
		const doReserveKind = (
			kind: SheetsRequestKind
		): { ok: boolean; retryAfterMs: number; scope?: string; reservationId?: string } => {
			if (typeof (adm as SheetsCoordAdmission).tryReserve === 'function' && !store)
				return (adm as SheetsCoordAdmission).tryReserve({
					kind,
					cost,
					spreadsheetId: request.spreadsheetId,
				})
			if (!store) return { ok: true, retryAfterMs: 0 }
			return tryReserveSheetsAdmission(store, {
				kind,
				projectKey: this.cfg.admissionProjectKey,
				principalKey: this.cfg.admissionPrincipalKey,
				cost,
				now: this.now(),
			})
		}
		for (const kind of kinds) {
			let r: { ok: boolean; retryAfterMs: number; scope?: string; reservationId?: string }
			try {
				r = withLock
					? (withLock.call(adm, () => doReserveKind(kind)) as typeof r)
					: doReserveKind(kind)
			} catch (e) {
				// Roll back kinds already reserved by THIS operation.
				if (store) {
					for (const done of kinds) {
						if (reservationIds[done])
							store.release({
								reservationId: reservationIds[done],
								kind: done,
								projectKey: this.cfg.admissionProjectKey ?? 'default',
								principalKey: this.cfg.admissionPrincipalKey ?? 'default',
								cost: reservedByKind[done],
								now: this.now(),
							})
					}
				}
				if (e instanceof SheetsError && e.code === 'QUOTA')
					return {
						deferred: this.deferralResponse(request, {
							retryAfterMs: e.retryAfterMs ?? 1000,
							scope: `${kind}-quota`,
						}),
						budget: null,
					}
				throw e
			}
			if (!r.ok) {
				if (store) {
					for (const done of kinds) {
						if (reservationIds[done])
							store.release({
								reservationId: reservationIds[done],
								kind: done,
								projectKey: this.cfg.admissionProjectKey ?? 'default',
								principalKey: this.cfg.admissionPrincipalKey ?? 'default',
								cost: reservedByKind[done],
								now: this.now(),
							})
					}
				}
				return {
					deferred: this.deferralResponse(request, {
						retryAfterMs: r.retryAfterMs,
						scope: r.scope ?? `${kind}-quota`,
					}),
					budget: null,
				}
			}
			reservedByKind[kind] = cost
			reservationIds[kind] = r.reservationId
		}
		const budget = createSheetsCallBudget({
			kind: kinds.includes('write') ? 'write' : 'read',
			reserved: cost * kinds.length,
			reservedByKind,
			reservationIds,
			projectKey: this.cfg.admissionProjectKey,
			principalKey: this.cfg.admissionPrincipalKey,
		})
		return { deferred: null, budget }
	}
	/** Release a finished operation's unused per-kind capacity (3.1). */
	private releaseBudget(budget: SheetsCallBudget | null | undefined): void {
		if (!budget) return
		try {
			releaseSheetsCallBudget(this.admissionStore(), budget, this.now())
		} catch {
			/* release is best-effort at the seam; capacity expires with the window */
		}
	}
	private chargeBudget(
		ctx: CoordExecutionContext,
		kind: SheetsRequestKind,
		countsAsMutation: boolean = kind === 'write'
	): void {
		if (!ctx.budget) return
		chargeSheetsCall(
			this.admissionStore(),
			ctx.budget,
			this.now(),
			undefined,
			kind,
			countsAsMutation
		)
	}
	private quotaDeferralFromError(request: CoordRequest, e: unknown): CoordResponse | null {
		if (e instanceof SheetsError && e.code === 'QUOTA' && e.details?.definiteUncommitted)
			return this.deferralResponse(request, {
				retryAfterMs: e.retryAfterMs ?? 1000,
				scope: `${request.operation === 'sheets.receiptQuery' ? 'read' : 'write'}-quota`,
			})
		return null
	}
	private async tableMeta(
		spreadsheetId: string,
		tableName: string,
		transport: SheetsTransport = this.cfg.transport
	): Promise<SheetsTableMeta> {
		return resolveTable({
			spreadsheetId,
			tableName,
			transport,
			cache: this.cache,
		})
	}
	private authorize(request: CoordRequest): CoordResponse | null {
		if (!this.cfg.allowedSpreadsheetIds.includes(request.spreadsheetId))
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'unauthorized',
				message: `Spreadsheet '${request.spreadsheetId}' is outside the coordinator's allowed scope.`,
			}
		const allowedTables = this.cfg.allowedTables ?? []
		if (request.operation === 'sheets.atomicBatch' && !request.tableName)
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'unauthorized',
				message: 'sheets.atomicBatch requires an allowlisted tableName scope.',
			}
		if (request.tableName && allowedTables.length > 0 && !allowedTables.includes(request.tableName))
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'unauthorized',
				message: `Table '${request.tableName}' is outside the coordinator's allowed scope.`,
			}
		return null
	}
	private isExpired(receipt: CoordReceipt): boolean {
		return receipt.expiresAt <= this.now()
	}
	private fingerprintOf(request: CoordRequest): string {
		return coordRequestFingerprint(request)
	}
	/**
	 * Request-bound receipt validation shared by BOTH coordinator runtime
	 * paths (async + sync, lookup + replay) (2.2): identity, payload
	 * fingerprint and authenticated scope are verified server-side before
	 * a receipt authorizes acknowledgement or replay. Returns a response
	 * when the receipt must NOT be honored (mismatch / wrong scope /
	 * expired / unverifiable legacy evidence); null when it is not
	 * applicable (no receipt) or fully valid.
	 */
	private validateReceiptLookup(
		request: CoordRequest,
		existing: CoordReceipt | null,
		fingerprint: string,
		authorizationNamespace: string
	): CoordResponse | null {
		if (!existing) return null
		if (existing.requestId !== request.requestId)
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'reconciliation-required',
				message: `Receipt identity '${existing.requestId}' does not match request '${request.requestId}'; explicit reconciliation required.`,
			}
		if (existing.spreadsheetId !== undefined && existing.spreadsheetId !== request.spreadsheetId)
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'reconciliation-required',
				message: `Receipt for '${request.requestId}' belongs to a different spreadsheet scope; explicit reconciliation required.`,
			}
		if (existing.authorizationNamespace !== authorizationNamespace)
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'reconciliation-required',
				message: 'Receipt authorization scope could not be verified.',
			}
		const expectedFingerprint =
			request.operation === 'sheets.receiptQuery' ? request.receiptFingerprint : fingerprint
		if (!existing.fingerprint)
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'reconciliation-required',
				message: `Receipt for '${request.requestId}' lacks a payload fingerprint; explicit reconciliation required.`,
			}
		if (expectedFingerprint !== undefined && existing.fingerprint !== expectedFingerprint)
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'reconciliation-required',
				message: `RequestId '${request.requestId}' fingerprint mismatch; refusing unsafe replay.`,
			}
		if (this.isExpired(existing))
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'reconciliation-required',
				message: `Receipt for '${request.requestId}' expired; explicit reconciliation required.`,
			}
		return null
	}
	/**
	 * Handle one coordinator request end-to-end. Never throws for expected
	 * outcomes: busy / definite / indeterminate are reported as responses.
	 */
	async handle(raw: CoordRequest): Promise<CoordResponse> {
		let request: CoordRequest
		try {
			request = validateCoordRequest(raw)
		} catch (e) {
			return {
				version: 1,
				requestId: (raw as CoordRequest)?.requestId ?? '',
				outcome: e instanceof SheetsCoordinationError ? e.outcome : 'unsupported',
				message: (e as Error).message,
			}
		}
		const denied = this.authorize(request)
		if (denied) return denied
		const resolveNamespace = this.cfg.resolveAuthorizationNamespace
		const authorizationNamespace = resolveNamespace ? resolveNamespace() : 'single-principal'
		if (!authorizationNamespace)
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'unauthorized',
				message: 'Coordinator could not establish the authenticated caller scope.',
			}
		const reserved = this.reserveLocked(request)
		if (reserved.deferred) return reserved.deferred
		const lock = this.cfg.lock
		let acquired = false
		try {
			acquired = lock.tryLock(this.lockTimeout())
		} catch {
			acquired = false
		}
		if (!acquired) {
			// Lock contention: nothing was dispatched under the reservation —
			// return the whole unused capacity (3.1).
			this.releaseBudget(reserved.budget)
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'busy',
				message: 'Coordinator script lock busy; no mutation was made.',
			}
		}
		const operationId = this.cfg.makeOperationId ? this.cfg.makeOperationId() : request.requestId
		const startedAt = this.now()
		const ctx: CoordExecutionContext = {
			authorizationNamespace,
			request,
			operationId,
			writeStatus: (info) => {
				try {
					// Optional status updates are omitted when capacity is scarce.
					this.chargeBudget(ctx, 'write', false)
					this.cfg.status?.writeCells(coordStatusCells(info))
				} catch {
					/* advisory only */
				}
			},
			clearStatus: () => {
				try {
					this.chargeBudget(ctx, 'write', false)
					this.cfg.status?.clearMatching(operationId)
				} catch {
					/* cleanup failure never holds the lock */
				}
			},
		}
		ctx.budget = reserved.budget ?? undefined
		this.wrapSeams(ctx)
		try {
			ctx.writeStatus({
				operationId,
				sessionLabel: request.sessionLabel ?? 'linq.ts session',
				startedAt,
				diagnosticExpiresAt: startedAt + this.lockTimeout(),
			})
			return await this.executeLocked(request, ctx)
		} catch (e) {
			return this.errorResponse(request, e)
		} finally {
			ctx.clearStatus()
			this.releaseBudget(reserved.budget)
			try {
				lock.releaseLock()
			} catch {
				/* releasing is best-effort at the seam */
			}
		}
	}
	/**
	 * Synchronous dispatch for Apps Script `doPost` (which must return
	 * synchronously). Requires synchronous seams: transport reads,
	 * `batchUpdate`, and receipt reads must settle without promises.
	 * A seam returning a promise fails explicitly as
	 * reconciliation-required (never a guessed outcome).
	 */
	handleSync(raw: CoordRequest): CoordResponse {
		let request: CoordRequest
		try {
			request = validateCoordRequest(raw)
		} catch (e) {
			return {
				version: 1,
				requestId: (raw as CoordRequest)?.requestId ?? '',
				outcome: e instanceof SheetsCoordinationError ? e.outcome : 'unsupported',
				message: (e as Error).message,
			}
		}
		const denied = this.authorize(request)
		if (denied) return denied
		const resolveNamespace = this.cfg.resolveAuthorizationNamespace
		const authorizationNamespace = resolveNamespace ? resolveNamespace() : 'single-principal'
		if (!authorizationNamespace)
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'unauthorized',
				message: 'Coordinator could not establish the authenticated caller scope.',
			}
		const reserved = this.reserveLocked(request)
		if (reserved.deferred) return reserved.deferred
		const lock = this.cfg.lock
		let acquired = false
		try {
			acquired = lock.tryLock(this.lockTimeout())
		} catch {
			acquired = false
		}
		if (!acquired) {
			// Lock contention: nothing was dispatched under the reservation —
			// return the whole unused capacity (3.1).
			this.releaseBudget(reserved.budget)
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'busy',
				message: 'Coordinator script lock busy; no mutation was made.',
			}
		}
		const operationId = this.cfg.makeOperationId ? this.cfg.makeOperationId() : request.requestId
		const startedAt = this.now()
		const ctx: CoordExecutionContext = {
			authorizationNamespace,
			request,
			operationId,
			writeStatus: (info) => {
				try {
					this.chargeBudget(ctx, 'write', false)
					this.cfg.status?.writeCells(coordStatusCells(info))
				} catch {
					/* advisory */
				}
			},
			clearStatus: () => {
				try {
					this.chargeBudget(ctx, 'write', false)
					this.cfg.status?.clearMatching(operationId)
				} catch {
					/* advisory */
				}
			},
		}
		ctx.budget = reserved.budget ?? undefined
		this.wrapSeams(ctx)
		try {
			ctx.writeStatus({
				operationId,
				sessionLabel: request.sessionLabel ?? 'linq.ts session',
				startedAt,
				diagnosticExpiresAt: startedAt + this.lockTimeout(),
			})
			return this.executeLockedSync(request, ctx)
		} catch (e) {
			return this.errorResponse(request, e)
		} finally {
			ctx.clearStatus()
			this.releaseBudget(reserved.budget)
			try {
				lock.releaseLock()
			} catch {
				/* best-effort */
			}
		}
	}

	private chargedSyncTransport(ctx?: CoordExecutionContext): CoordSyncSheetsTransport {
		return ctx?.syncTransport ?? this.syncTransportOrThrow()
	}
	private syncTransportOrThrow(): CoordSyncSheetsTransport {
		const t = this.cfg.syncTransport
		if (!t)
			throw new SheetsError(
				'UNSUPPORTED_WRITE',
				'handleSync requires cfg.syncTransport (CoordSyncSheetsTransport: getSpreadsheetMetadataSync/readGridValuesSync/readByMetadataSync/findRowMetadataSync/createRowMetadataSync/deleteRowMetadataSync).',
				{ operation: 'handleSync' }
			)
		return t
	}
	private syncBatchOrThrow(): CoordSyncBatchTransport {
		if (this.cfg.syncBatch) return this.cfg.syncBatch
		const b = this.cfg.batch as CoordBatchTransport & Partial<CoordSyncBatchTransport>
		if (
			typeof b.batchUpdateSync === 'function' &&
			typeof b.readGridValuesBySheetIdSync === 'function'
		)
			return b as CoordSyncBatchTransport
		throw new SheetsError(
			'UNSUPPORTED_WRITE',
			'handleSync requires cfg.syncBatch (CoordSyncBatchTransport: batchUpdateSync/readGridValuesBySheetIdSync) or a batch transport implementing them.',
			{ operation: 'handleSync' }
		)
	}
	private syncReceiptsOrThrow(): CoordSyncReceiptStore {
		const r = this.cfg.receipts as (CoordReceiptStore & Partial<CoordSyncReceiptStore>) | undefined
		if (
			r &&
			typeof r.getSync === 'function' &&
			typeof r.planReceiptSync === 'function' &&
			typeof r.putSync === 'function'
		)
			return r as CoordSyncReceiptStore
		throw new SheetsError(
			'UNSUPPORTED_WRITE',
			'handleSync requires a synchronous receipt store (SheetsCoordReceiptStore with sync seams or MemoryCoordReceiptStore).',
			{ operation: 'handleSync' }
		)
	}
	private isPreMutationPrepareError(e: unknown): boolean {
		return (
			e instanceof SheetsError &&
			(e.code === 'TABLE_NOT_FOUND' ||
				e.code === 'MISSING_KEY' ||
				e.code === 'DUPLICATE_KEY' ||
				e.code === 'INVALID_SCHEMA')
		)
	}
	private executeLockedSync(request: CoordRequest, ctx: CoordExecutionContext): CoordResponse {
		const receipts = this.syncReceiptsOrThrow()
		const fingerprint = this.fingerprintOf(request)
		// Receipt lookup is a Google read: charge before scanning (sync path).
		try {
			this.chargeBudget(ctx, 'read')
		} catch (e) {
			const daily = this.quotaDeferralFromError(request, e)
			if (daily) return daily
			return this.errorResponse(request, e)
		}
		// One scan serves lookup + receipt planning for this operation only (never
		// cached across operations, so another instance's commits are observed).
		let view: CoordReceiptOperationView | null = null
		let existing: CoordReceipt | null
		try {
			if (receipts.lookupAndPlanSync) {
				view = receipts.lookupAndPlanSync(request.spreadsheetId, request.requestId)
				existing = view.existing
			} else {
				existing = receipts.getSync(request.spreadsheetId, request.requestId)
			}
		} catch (e) {
			return this.errorResponse(request, e)
		}
		if (request.operation === 'sheets.receiptQuery') {
			const invalidQ = this.validateReceiptLookup(
				request,
				existing,
				fingerprint,
				ctx.authorizationNamespace
			)
			if (invalidQ) return invalidQ
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'receipt',
				receipt: publicReceipt(existing),
			}
		}
		if (existing) {
			const invalid = this.validateReceiptLookup(
				request,
				existing,
				fingerprint,
				ctx.authorizationNamespace
			)
			if (invalid) return invalid
			if (existing.outcome === 'ok')
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'ok',
					affected: existing.affected,
					rows: existing.rows,
					prepared: existing.prepared,
					skipped: existing.skipped,
					reconciled: existing.reconciled,
					receipt: publicReceipt(existing),
				}
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'definitely-failed',
				message: 'Recorded terminal failure for this requestId.',
				receipt: publicReceipt(existing),
			}
		}
		let planned: PlannedWrite
		try {
			planned = this.planSync(request, ctx)
		} catch (e) {
			const budgetDeferral = this.quotaDeferralFromError(request, e)
			if (budgetDeferral) return budgetDeferral
			if (e instanceof SheetsError && e.code === 'RESOURCE_LIMIT')
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'unsupported',
					message: e.message,
				}
			if (request.operation === 'sheets.prepareTable' && !this.isPreMutationPrepareError(e))
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'reconciliation-required',
					message: `prepareTable may have partially applied metadata (${(e as Error)?.message ?? String(e)}); reconcile with prepareTable before retrying.`,
				}
			return this.errorResponse(request, e)
		}
		const receipt: CoordReceipt = {
			requestId: request.requestId,
			fingerprint,
			outcome: 'ok',
			affected: planned.affected,
			rows: planned.rows,
			prepared: planned.prepared,
			skipped: planned.skipped,
			reconciled: planned.reconciled,
			createdAt: this.now(),
			expiresAt: this.now() + this.receiptTtl(),
			authorizationNamespace: ctx.authorizationNamespace,
			spreadsheetId: request.spreadsheetId,
		}
		let receiptRequests: CoordNativeRequest[]
		try {
			receiptRequests = view
				? view.planReceipt(receipt)
				: receipts.planReceiptSync(request.spreadsheetId, receipt)
		} catch (e) {
			if (e instanceof SheetsError && (e.code === 'QUOTA' || e.retryability === 'safe-retry'))
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'definitely-failed',
					retryable: true,
					message: e.message,
				}
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'indeterminate',
				message: `Receipt planning failed before mutation (${(e as Error)?.message ?? String(e)}); no business writes were made. Fix receipt store configuration and retry.`,
			}
		}
		const allRequests = [...planned.requests, ...receiptRequests]
		try {
			assertBatchLimits(allRequests, request.operation, request.tableName)
		} catch (e) {
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'unsupported',
				message: (e as Error).message,
			}
		}
		if (allRequests.length > 0) {
			try {
				const out = (ctx.syncBatch ?? this.syncBatchOrThrow()).batchUpdateSync(
					request.spreadsheetId,
					allRequests
				)
				if (
					out !== null &&
					typeof out === 'object' &&
					typeof (out as { then?: unknown }).then === 'function'
				)
					throw new Error('batchUpdateSync returned a promise on the synchronous path')
			} catch (e) {
				// A budget denial before the native call means nothing was sent.
				const budgetDeferral = this.quotaDeferralFromError(request, e)
				if (budgetDeferral) return budgetDeferral
				try {
					receipts.invalidateSync?.(request.spreadsheetId)
				} catch {
					/* best-effort invalidation */
				}
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'indeterminate',
					message: `Native batch outcome uncertain (${(e as Error)?.message ?? String(e)}); query the receipt before retrying.`,
				}
			}
		}
		try {
			receipts.putSync(receipt)
		} catch (e) {
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'indeterminate',
				message: `Business writes committed but receipt persistence failed (${(e as Error)?.message ?? String(e)}); reconcile by key before retrying.`,
				receipt: publicReceipt(receipt),
			}
		}
		return {
			version: 1,
			requestId: request.requestId,
			outcome: 'ok',
			affected: planned.affected,
			rows: planned.rows,
			prepared: planned.prepared,
			skipped: planned.skipped,
			reconciled: planned.reconciled,
			receipt: publicReceipt(receipt),
		}
	}

	private planSync(request: CoordRequest, ctx: CoordExecutionContext): PlannedWrite {
		switch (request.operation) {
			case 'sheets.write':
				return this.planWriteSync(request, ctx)
			case 'sheets.prepareTable':
				return this.planPrepareSync(request, ctx)
			case 'sheets.atomicBatch':
				return this.planAtomicSync(request, ctx)
			default:
				throw new SheetsError(
					'UNSUPPORTED_WRITE',
					`Unsupported coordinator operation '${request.operation}'.`,
					{ operation: request.operation }
				)
		}
	}

	private tableMetaSync(
		spreadsheetId: string,
		tableName: string,
		ctx?: CoordExecutionContext
	): SheetsTableMeta {
		const snap = this.chargedSyncTransport(ctx).getSpreadsheetMetadataSync(spreadsheetId)
		const found = snap.tables.find((x) => x.tableName === tableName)
		if (!found)
			throw new SheetsError(
				'TABLE_NOT_FOUND',
				`Native table '${tableName}' not found in spreadsheet '${spreadsheetId}'.`,
				{ spreadsheetId, table: tableName, operation: 'from' }
			)
		this.cache.tables.set(tableName, found)
		return found
	}
	private gridSync(
		spreadsheetId: string,
		table: SheetsTableMeta,
		ctx?: CoordExecutionContext
	): { values: SheetsCell[][] } {
		return this.chargedSyncTransport(ctx).readGridValuesSync(spreadsheetId, table.gridRange)
	}
	private decodedSync(
		spreadsheetId: string,
		table: SheetsTableMeta,
		ctx?: CoordExecutionContext
	): Record<string, unknown>[] {
		const grid = this.gridSync(spreadsheetId, table, ctx)
		const rows: Record<string, unknown>[] = []
		for (let r = 0; r < grid.values.length; r++) {
			const full = grid.values[r]
			const start = table.gridRange.startColumnIndex
			const cells =
				start > 0 && full.length > table.columns.length
					? full.slice(start, start + table.columns.length)
					: full
			if (
				cells.every(
					(c) =>
						(c.effectiveValue === null ||
							c.effectiveValue === undefined ||
							c.effectiveValue === '') &&
						!c.formula &&
						!c.error
				)
			)
				continue
			const row: Record<string, unknown> = {}
			for (let c = 0; c < table.columns.length; c++) {
				const col = table.columns[c]
				const cell = cells[c] ?? { effectiveValue: null }
				row[col.columnName] = decodeCell({
					spreadsheetId,
					tableName: table.tableName,
					column: col,
					cell,
					rowNumber: table.gridRange.startRowIndex + r + 1,
					columnIndex: table.gridRange.startColumnIndex + c,
				})
			}
			rows.push(row)
		}
		return rows
	}
	private formulaColumnsSync(
		spreadsheetId: string,
		table: SheetsTableMeta,
		ctx?: CoordExecutionContext
	): Set<string> {
		const grid = this.gridSync(spreadsheetId, table, ctx)
		const out = new Set<string>()
		for (const row of grid.values)
			row.forEach((cell, i) => {
				if (cell.formula && table.columns[i]) out.add(table.columns[i].columnName)
			})
		return out
	}
	private resolveTargetsSync(
		spreadsheetId: string,
		table: SheetsTableMeta,
		keys: string[],
		rows: Record<string, unknown>[],
		ctx?: CoordExecutionContext
	): CoordTarget[] {
		const t = this.chargedSyncTransport(ctx)
		const ids = rows.map((r) => `${table.tableId}:${keyString(r, keys)}`)
		const found = t.findRowMetadataSync(spreadsheetId, SHEETS_ROW_METADATA_KEY, ids)
		const byValue = new Map<string, { metadataId: number; rowIndex: number }[]>()
		for (const f of found) {
			const g = byValue.get(f.value) ?? []
			g.push({ metadataId: f.metadataId, rowIndex: f.rowIndex })
			byValue.set(f.value, g)
		}
		return rows.map((row) => {
			const id = `${table.tableId}:${keyString(row, keys)}`
			const hits = byValue.get(id) ?? []
			if (hits.length === 0)
				throw new SheetsError(
					'MISSING_METADATA',
					`No prepared metadata for key ${keyString(row, keys)} in '${table.tableName}'; run prepareTable first.`,
					{ table: table.tableName, operation: 'resolveMetadata' }
				)
			if (hits.length > 1)
				throw new SheetsError(
					'AMBIGUOUS_METADATA',
					`Ambiguous metadata for key ${keyString(row, keys)} in '${table.tableName}'.`,
					{ table: table.tableName, operation: 'resolveMetadata' }
				)
			return { metadataId: hits[0].metadataId, rowIndex: hits[0].rowIndex, key: id, row }
		})
	}
	private verifyKeysSync(
		spreadsheetId: string,
		table: SheetsTableMeta,
		keys: string[],
		targets: CoordTarget[],
		ctx?: CoordExecutionContext
	): void {
		if (targets.length === 0) return
		const current = this.chargedSyncTransport(ctx).readByMetadataSync(
			spreadsheetId,
			targets.map((x) => x.metadataId)
		)
		const byId = new Map(current.rows.map((r) => [r.metadataId, r]))
		for (const target of targets) {
			const row = byId.get(target.metadataId)
			if (!row)
				throw new SheetsError(
					'STALE_TARGET',
					`Prepared target ${target.metadataId} disappeared before the write; nothing was mutated for that record.`,
					{ table: table.tableName, operation: 'verifyKeys' }
				)
			const colOffset = table.gridRange.startColumnIndex
			const win = row.cells.slice(colOffset, colOffset + table.columns.length)
			const decoded: Record<string, unknown> = {}
			table.columns.forEach((c, i) => {
				const rawCell = win[i] ?? { effectiveValue: null }
				const cell: SheetsCell =
					typeof rawCell === 'object' && rawCell !== null && 'effectiveValue' in rawCell
						? (rawCell as SheetsCell)
						: { effectiveValue: rawCell as unknown }
				try {
					decoded[c.columnName] = decodeCell({
						spreadsheetId,
						tableName: table.tableName,
						column: c,
						cell,
						rowNumber: 0,
						columnIndex: i,
					})
				} catch {
					decoded[c.columnName] = cell.effectiveValue ?? null
				}
			})
			const now = `${table.tableId}:${keyString(decoded, keys)}`
			if (now !== target.key)
				throw new SheetsError(
					'KEY_MISMATCH',
					`Key mismatch for prepared target ${target.metadataId}: expected ${target.key}, found ${now}.`,
					{ table: table.tableName, operation: 'verifyKeys' }
				)
		}
	}
	private planWriteSync(request: CoordRequest, ctx?: CoordExecutionContext): PlannedWrite {
		const command = validateCoordCommand(request.command as CoordWriteCommand)
		const table = this.tableMetaSync(request.spreadsheetId, request.tableName!, ctx)
		if (command.kind === 'insert') {
			const keys = validateKeys(table, request.keys, 'insert')
			const current = this.decodedSync(request.spreadsheetId, table, ctx)
			const formulas = this.formulaColumnsSync(request.spreadsheetId, table, ctx)
			return buildInsertRequests({ table, keys, rows: command.rows, current, formulas })
		}
		const keys = validateKeys(table, request.keys, command.kind)
		const current = this.decodedSync(request.spreadsheetId, table, ctx)
		const matched = matchRowsPure(current, command)
		if (matched.length === 0 && command.expected === 'one')
			throw new Error(`Expected exactly one row for ${command.kind}, but no rows matched.`)
		if (command.expected === 'one' && matched.length > 1)
			throw new Error(
				`Expected exactly one row for ${command.kind}, but ${matched.length} rows matched.`
			)
		if (matched.length === 0) return { requests: [], affected: 0, rows: [] }
		const emptyMatch =
			command.match.kind === 'partial' &&
			Object.values(command.match.values).every((v) => v === undefined)
		if (emptyMatch && !(command as { allowFullTable?: boolean }).allowFullTable)
			throw new Error(
				'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
			)
		const targets = this.resolveTargetsSync(request.spreadsheetId, table, keys, matched, ctx)
		this.verifyKeysSync(request.spreadsheetId, table, keys, targets, ctx)
		const formulas =
			command.kind === 'update'
				? this.formulaColumnsSync(request.spreadsheetId, table, ctx)
				: new Set<string>()
		return buildUpdateDeleteRequests({ table, keys, command, current, targets, formulas })
	}
	private planPrepareSync(request: CoordRequest, ctx?: CoordExecutionContext): PlannedWrite {
		const t = this.chargedSyncTransport(ctx)
		const table = this.tableMetaSync(request.spreadsheetId, request.tableName!, ctx)
		const keys = validateKeys(table, request.keys, 'prepareTable')
		const rows = this.decodedSync(request.spreadsheetId, table, ctx)
		const seen = new Map<string, number>()
		for (const row of rows) {
			validateRowKeys(row, keys, { table: table.tableName })
			const ks = keyString(row, keys)
			seen.set(ks, (seen.get(ks) ?? 0) + 1)
		}
		for (const [ks, n] of seen)
			if (n > 1)
				throw new SheetsError(
					'DUPLICATE_KEY',
					`Duplicate key ${ks} in '${table.tableName}': resolve duplicates before preparing.`,
					{ table: table.tableName, operation: 'prepareTable' }
				)
		if (rows.length === 0)
			return { requests: [], affected: 0, prepared: 0, skipped: 0, reconciled: 0 }
		const identities = rows.map((r) => `${table.tableId}:${keyString(r, keys)}`)
		const existing = t.findRowMetadataSync(
			request.spreadsheetId,
			SHEETS_ROW_METADATA_KEY,
			identities
		)
		const expectedRow = (i: number) => table.gridRange.startRowIndex + i + 1
		const misplaced = existing.filter((e) => {
			const i = identities.indexOf(e.value)
			return i >= 0 && e.rowIndex !== expectedRow(i)
		})
		if (misplaced.length > 0)
			t.deleteRowMetadataSync(
				request.spreadsheetId,
				misplaced.map((e) => e.metadataId)
			)
		const have = new Set(existing.filter((e) => !misplaced.includes(e)).map((e) => e.value))
		const needIdx: number[] = []
		identities.forEach((id, i) => {
			if (!have.has(id)) needIdx.push(i)
		})
		if (needIdx.length === 0)
			return {
				requests: [],
				affected: 0,
				prepared: 0,
				skipped: rows.length,
				reconciled: misplaced.length,
			}
		const entries = needIdx.map((i) => ({
			rowIndex: table.gridRange.startRowIndex + i + 1,
			sheetId: table.sheetId,
			value: identities[i],
		}))
		t.createRowMetadataSync(request.spreadsheetId, entries)
		const reconciled = misplaced.filter((e) => needIdx.includes(identities.indexOf(e.value))).length
		return {
			requests: [],
			affected: needIdx.length,
			prepared: needIdx.length,
			skipped: rows.length - needIdx.length,
			reconciled,
		}
	}
	private planAtomicSync(request: CoordRequest, ctx: CoordExecutionContext): PlannedWrite {
		const table = this.tableMetaSync(request.spreadsheetId, request.tableName!, ctx)
		const contributions = []
		for (const [, handler] of selectHandlers(this.cfg.handlers, request)) {
			const extra = handler.plan({ request, ctx }) as unknown
			if (
				extra !== null &&
				typeof extra === 'object' &&
				typeof (extra as { then?: unknown }).then === 'function'
			)
				throw new SheetsError(
					'INDETERMINATE',
					'Trusted handler returned a promise on the synchronous Apps Script path; handlers must be synchronous there (or use async handle).',
					{ operation: 'sheets.atomicBatch' }
				)
			contributions.push(
				extra as {
					cells?: CoordAtomicBatch['cells']
					companion?: CoordAtomicBatch['cells']
					metadata?: CoordAtomicBatch['metadata']
				}
			)
		}
		return buildAtomicRequests(table, contributions)
	}

	private errorResponse(request: CoordRequest, e: unknown): CoordResponse {
		// Typed classification only — never message regexes (a "locked" word in an
		// unrelated message must not become a retryable busy).
		if (e instanceof SheetsError) {
			if (e.code === 'INDETERMINATE')
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'reconciliation-required',
					message: e.message,
				}
			if (e.code === 'RESOURCE_LIMIT')
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'unsupported',
					message: e.message,
				}
			// Quota/safe-retry errors are retryable but are NOT lock-timeout busy:
			// busy is reserved for script-lock acquisition (see handle/handleSync).
			// Surface them as definitely-failed with the typed message; callers
			// distinguish retryability via SheetsError at the provider layer.
			if (e.code === 'QUOTA' || e.retryability === 'safe-retry')
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'definitely-failed',
					retryable: true,
					message: e.message,
				}
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'definitely-failed',
				message: e.message,
			}
		}
		return {
			version: 1,
			requestId: request.requestId,
			outcome: 'definitely-failed',
			message: (e as Error)?.message ?? String(e),
		}
	}

	/** Existing-receipt replay/conflict handling shared by async/sync paths. Returns a response when dedup short-circuits. */
	private replayResponse(
		request: CoordRequest,
		existing: CoordReceipt | null,
		fingerprint: string,
		authorizationNamespace: string
	): CoordResponse | null {
		if (!existing) return null
		const invalid = this.validateReceiptLookup(
			request,
			existing,
			fingerprint,
			authorizationNamespace
		)
		if (invalid) return invalid
		if (existing.outcome === 'ok')
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'ok',
				affected: existing.affected,
				rows: existing.rows,
				prepared: existing.prepared,
				skipped: existing.skipped,
				reconciled: existing.reconciled,
				receipt: publicReceipt(existing),
			}
		return {
			version: 1,
			requestId: request.requestId,
			outcome: 'definitely-failed',
			message: 'Recorded terminal failure for this requestId.',
			receipt: publicReceipt(existing),
		}
	}

	private async executeLocked(
		request: CoordRequest,
		ctx: CoordExecutionContext
	): Promise<CoordResponse> {
		const receipts = this.cfg.receipts!
		const fingerprint = this.fingerprintOf(request)
		// Receipt queries: lookup only (charged as one read when budgeted),
		// validated with the same identity/fingerprint/scope/expiry checks
		// as replay (2.2) — an unverifiable receipt never authorizes ack.
		if (request.operation === 'sheets.receiptQuery') {
			if (ctx.budget) this.chargeBudget(ctx, 'read')
			const existingQ = await receipts.get(request.spreadsheetId, request.requestId)
			const invalidQ = this.validateReceiptLookup(
				request,
				existingQ,
				fingerprint,
				ctx.authorizationNamespace
			)
			if (invalidQ) return invalidQ
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'receipt',
				receipt: publicReceipt(existingQ),
			}
		}
		// Fresh pre-plan lookup every operation — planning (e.g. insert duplicate-key checks) must see committed state, and dedup must never serve a stale cached scan.
		// The lookup IS a Google read: charge it before scanning (receipt
		// lookups consume read budget; exhaustion defers before mutation).
		try {
			this.chargeBudget(ctx, 'read')
		} catch (e) {
			const d = this.quotaDeferralFromError(request, e)
			if (d) return d
			return this.errorResponse(request, e)
		}
		let view: CoordReceiptOperationView | null = null
		{
			let existing: CoordReceipt | null
			try {
				if (receipts.lookupAndPlan) {
					view = await receipts.lookupAndPlan(request.spreadsheetId, request.requestId)
					existing = view.existing
				} else {
					existing = await receipts.get(request.spreadsheetId, request.requestId)
				}
			} catch (e) {
				if (e instanceof SheetsError && (e.code === 'QUOTA' || e.retryability === 'safe-retry'))
					return {
						version: 1,
						requestId: request.requestId,
						outcome: 'definitely-failed',
						retryable: true,
						message: e.message,
					}
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'indeterminate',
					message: `Receipt lookup failed before mutation (${(e as Error)?.message ?? String(e)}); fix receipt store configuration and retry.`,
				}
			}
			const replayed = this.replayResponse(
				request,
				existing,
				fingerprint,
				ctx.authorizationNamespace
			)
			if (replayed) return replayed
		}
		let planned: PlannedWrite
		try {
			planned = await this.plan(request, ctx)
		} catch (e) {
			const budgetDeferral = this.quotaDeferralFromError(request, e)
			if (budgetDeferral) return budgetDeferral
			if (e instanceof SheetsError && e.code === 'RESOURCE_LIMIT')
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'unsupported',
					message: e.message,
				}
			if (request.operation === 'sheets.prepareTable' && !this.isPreMutationPrepareError(e))
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'reconciliation-required',
					message: `prepareTable may have partially applied metadata (${(e as Error)?.message ?? String(e)}); reconcile with prepareTable before retrying.`,
				}
			return this.errorResponse(request, e)
		}
		const receipt: CoordReceipt = {
			requestId: request.requestId,
			fingerprint,
			outcome: 'ok',
			affected: planned.affected,
			rows: planned.rows,
			prepared: planned.prepared,
			skipped: planned.skipped,
			reconciled: planned.reconciled,
			createdAt: this.now(),
			expiresAt: this.now() + this.receiptTtl(),
			authorizationNamespace: ctx.authorizationNamespace,
			spreadsheetId: request.spreadsheetId,
		}
		let receiptRequests: CoordNativeRequest[]
		try {
			receiptRequests = view
				? view.planReceipt(receipt)
				: await receipts.planReceipt(request.spreadsheetId, receipt)
		} catch (e) {
			if (e instanceof SheetsError && (e.code === 'QUOTA' || e.retryability === 'safe-retry'))
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'definitely-failed',
					retryable: true,
					message: e.message,
				}
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'indeterminate',
				message: `Receipt planning failed before mutation (${(e as Error)?.message ?? String(e)}); no business writes were made. Fix receipt store configuration and retry.`,
			}
		}
		const allRequests = [...planned.requests, ...receiptRequests]
		try {
			assertBatchLimits(allRequests, request.operation, request.tableName)
		} catch (e) {
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'unsupported',
				message: (e as Error).message,
			}
		}
		if (allRequests.length > 0) {
			try {
				await (ctx.batch ?? this.cfg.batch).batchUpdate(request.spreadsheetId, allRequests)
			} catch (e) {
				// A budget denial before the native call means nothing was sent.
				const budgetDeferral = this.quotaDeferralFromError(request, e)
				if (budgetDeferral) return budgetDeferral
				// Batch outcome uncertain: invalidate only — NEVER record a receipt.
				try {
					receipts.invalidate?.(request.spreadsheetId)
				} catch {
					/* best-effort invalidation */
				}
				return {
					version: 1,
					requestId: request.requestId,
					outcome: 'indeterminate',
					message: `Native batch outcome uncertain (${(e as Error)?.message ?? String(e)}); business writes and receipt may or may not have committed together. Query the receipt before retrying.`,
				}
			}
		}
		try {
			await receipts.put(receipt)
		} catch (e) {
			return {
				version: 1,
				requestId: request.requestId,
				outcome: 'indeterminate',
				message: `Business writes committed but receipt persistence failed (${(e as Error)?.message ?? String(e)}); reconcile by key before retrying.`,
				receipt: publicReceipt(receipt),
			}
		}
		return {
			version: 1,
			requestId: request.requestId,
			outcome: 'ok',
			affected: planned.affected,
			rows: planned.rows,
			prepared: planned.prepared,
			skipped: planned.skipped,
			reconciled: planned.reconciled,
			receipt: publicReceipt(receipt),
		}
	}

	private async plan(request: CoordRequest, ctx: CoordExecutionContext): Promise<PlannedWrite> {
		switch (request.operation) {
			case 'sheets.write':
				return this.planWrite(request, ctx)
			case 'sheets.prepareTable':
				return this.planPrepare(request, ctx)
			case 'sheets.atomicBatch':
				return this.planAtomic(request, ctx)
			default:
				throw new SheetsError(
					'UNSUPPORTED_WRITE',
					`Unsupported coordinator operation '${request.operation}'.`,
					{ operation: request.operation }
				)
		}
	}

	private matchRows(
		rows: Record<string, unknown>[],
		command: CoordWriteCommand
	): Record<string, unknown>[] {
		return matchRowsPure(rows, command)
	}

	private async currentDecoded(
		spreadsheetId: string,
		table: SheetsTableMeta,
		transport: SheetsTransport = this.cfg.transport
	): Promise<Record<string, unknown>[]> {
		const ctx = { spreadsheetId, transport, cache: this.cache, owner: this }
		return fetchTableRows(ctx, table)
	}

	private async formulaColumns(
		spreadsheetId: string,
		table: SheetsTableMeta,
		transport: SheetsTransport = this.cfg.transport
	): Promise<Set<string>> {
		const grid = await transport.readGridValues(spreadsheetId, table.gridRange)
		const out = new Set<string>()
		for (const row of grid.values)
			row.forEach((cell, i) => {
				if (cell.formula && table.columns[i]) out.add(table.columns[i].columnName)
			})
		return out
	}

	private async planWrite(
		request: CoordRequest,
		ctx?: CoordExecutionContext
	): Promise<PlannedWrite> {
		const command = validateCoordCommand(request.command as CoordWriteCommand)
		return command.kind === 'insert'
			? this.planInsert(request, command, ctx)
			: this.planUpdateDelete(request, command, ctx)
	}

	private async planInsert(
		request: CoordRequest,
		command: Extract<CoordWriteCommand, { kind: 'insert' }>,
		ctx?: CoordExecutionContext
	): Promise<PlannedWrite> {
		const transport = ctx?.transport ?? this.cfg.transport
		const table = await this.tableMeta(request.spreadsheetId, request.tableName!, transport)
		const keys = validateKeys(table, request.keys, 'insert')
		const current = await this.currentDecoded(request.spreadsheetId, table, transport)
		const formulas = await this.formulaColumns(request.spreadsheetId, table, transport)
		return buildInsertRequests({ table, keys, rows: command.rows, current, formulas })
	}

	private async planUpdateDelete(
		request: CoordRequest,
		command: Extract<CoordWriteCommand, { kind: 'update' | 'delete' }>,
		ctx?: CoordExecutionContext
	): Promise<PlannedWrite> {
		const transport = ctx?.transport ?? this.cfg.transport
		const table = await this.tableMeta(request.spreadsheetId, request.tableName!, transport)
		const keys = validateKeys(table, request.keys, command.kind)
		const current = await this.currentDecoded(request.spreadsheetId, table, transport)
		const matched = this.matchRows(current, command)
		if (matched.length === 0 && command.expected === 'one')
			throw new Error(`Expected exactly one row for ${command.kind}, but no rows matched.`)
		if (command.expected === 'one' && matched.length > 1)
			throw new Error(
				`Expected exactly one row for ${command.kind}, but ${matched.length} rows matched.`
			)
		if (matched.length === 0) return { requests: [], affected: 0, rows: [] }
		const emptyMatch =
			command.match.kind === 'partial' &&
			Object.values(command.match.values).every((v) => v === undefined)
		if (emptyMatch && !(command as { allowFullTable?: boolean }).allowFullTable)
			throw new Error(
				'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
			)
		const writeCtx = {
			spreadsheetId: request.spreadsheetId,
			transport,
			table,
			keys,
		}
		const targets = await resolveTargets(writeCtx, matched)
		await verifyKeyStillMatches(writeCtx, targets, table)
		const formulas =
			command.kind === 'update'
				? await this.formulaColumns(request.spreadsheetId, table, transport)
				: new Set<string>()
		return buildUpdateDeleteRequests({ table, keys, command, current, targets, formulas })
	}

	private async planPrepare(
		request: CoordRequest,
		ctx?: CoordExecutionContext
	): Promise<PlannedWrite> {
		const transport = ctx?.transport ?? this.cfg.transport
		const table = await this.tableMeta(request.spreadsheetId, request.tableName!, transport)
		const keys = validateKeys(table, request.keys, 'prepareTable')
		const res = await prepareTableImpl({
			spreadsheetId: request.spreadsheetId,
			transport,
			cache: this.cache,
			tableName: request.tableName!,
			keys,
			readRows: (t) => this.currentDecoded(request.spreadsheetId, t, transport),
		})
		return {
			requests: [],
			affected: res.prepared,
			prepared: res.prepared,
			skipped: res.skipped,
			reconciled: res.reconciled,
		}
	}

	private async planAtomic(
		request: CoordRequest,
		ctx: CoordExecutionContext
	): Promise<PlannedWrite> {
		const transport = ctx.transport ?? this.cfg.transport
		const table = await this.tableMeta(request.spreadsheetId, request.tableName!, transport)
		const contributions = []
		for (const [, handler] of selectHandlers(this.cfg.handlers, request)) {
			contributions.push(await handler.plan({ request, ctx }))
		}
		return buildAtomicRequests(table, contributions)
	}
}

/** Select handlers for an atomicBatch request: named handler only, else all registered (documented default). Unknown name rejects. */
function selectHandlers(
	handlers: Readonly<Record<string, CoordTrustedHandler>> | undefined,
	request: CoordRequest
): [string, CoordTrustedHandler][] {
	const wanted = (request.batch as { handler?: string } | undefined)?.handler
	const entries = Object.entries(handlers ?? {})
	if (!wanted) return entries
	const found = entries.filter(([name]) => name === wanted)
	if (found.length === 0)
		throw new SheetsError(
			'UNSUPPORTED_WRITE',
			`No trusted atomic handler named '${wanted}' is registered.`,
			{ operation: 'sheets.atomicBatch' }
		)
	return found
}

/** Pure insert builder shared by async/sync planners (no I/O). */
function buildInsertRequests(args: {
	table: SheetsTableMeta
	keys: string[]
	rows: Record<string, unknown>[]
	current: Record<string, unknown>[]
	formulas: Set<string>
}): PlannedWrite {
	const { table, keys, rows, current, formulas } = args
	for (const r of rows) validateRowKeys(r, keys, { table: table.tableName })
	const seen = new Map<string, number>()
	for (const r of rows) seen.set(keyString(r, keys), (seen.get(keyString(r, keys)) ?? 0) + 1)
	for (const [ks, n] of seen)
		if (n > 1)
			throw new SheetsError('DUPLICATE_KEY', `Duplicate key ${ks} in insert batch.`, {
				table: table.tableName,
				operation: 'insert',
			})
	const have = new Set(current.map((r) => keyString(r, keys)))
	for (const r of rows)
		if (have.has(keyString(r, keys)))
			throw new SheetsError('DUPLICATE_KEY', `Duplicate key ${keyString(r, keys)} in insert.`, {
				table: table.tableName,
				operation: 'insert',
			})
	const requests: CoordNativeRequest[] = []
	// appendCells appends after the native table's last row; metadata location
	// assumes that position is table.gridRange.endRowIndex (native table
	// semantics). A live endpoint check should confirm this for tables with
	// trailing blank rows inside the reported grid range.
	const startRow = table.gridRange.endRowIndex
	rows.forEach((r, i) => {
		const sparse = table.columns.map((c) => {
			if (formulas.has(c.columnName)) return null
			const v = r[c.columnName]
			return v === undefined || v === null ? '' : v
		})
		requests.push({
			appendCells: {
				sheetId: table.sheetId,
				tableId: table.tableId,
				rows: [{ values: sparse.map((v) => toUserEntered(v)) }],
				fields: 'userEnteredValue',
			},
		})
		requests.push({
			createDeveloperMetadata: {
				developerMetadata: {
					metadataKey: SHEETS_ROW_METADATA_KEY,
					metadataValue: `${table.tableId}:${keyString(r, keys)}`,
					location: { row: startRow + i + 1, sheetId: table.sheetId },
					visibility: 'DOCUMENT',
				},
			},
		})
	})
	assertBatchLimits(requests, 'insert', table.tableName)
	return { requests, affected: rows.length, rows: rows.map((r) => ({ ...r })) }
}

/** Metadata target with row position (shared async/sync shape). */
interface CoordTarget {
	metadataId: number
	rowIndex: number
	key: string
	row: Record<string, unknown>
}

/** Pure update/delete builder shared by async/sync planners (no I/O). */
function buildUpdateDeleteRequests(args: {
	table: SheetsTableMeta
	keys: string[]
	command: Extract<CoordWriteCommand, { kind: 'update' | 'delete' }>
	current: Record<string, unknown>[]
	targets: CoordTarget[]
	formulas: Set<string>
}): PlannedWrite {
	const { table, keys, command, current, targets, formulas } = args
	const matched = matchRowsPure(current, command)
	if (matched.length === 0 && command.expected === 'one')
		throw new Error(`Expected exactly one row for ${command.kind}, but no rows matched.`)
	if (command.expected === 'one' && matched.length > 1)
		throw new Error(
			`Expected exactly one row for ${command.kind}, but ${matched.length} rows matched.`
		)
	if (matched.length === 0) return { requests: [], affected: 0, rows: [] }
	const emptyMatch =
		command.match.kind === 'partial' &&
		Object.values(command.match.values).every((v) => v === undefined)
	if (emptyMatch && !(command as { allowFullTable?: boolean }).allowFullTable)
		throw new Error(
			'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
		)
	const byKey = new Map(targets.map((t) => [keyString(t.row, keys), t]))
	const requests: CoordNativeRequest[] = []
	const completed: Record<string, unknown>[] = []
	for (const row of matched) {
		const target = byKey.get(keyString(row, keys))
		if (!target)
			throw new SheetsError(
				'MISSING_METADATA',
				`No prepared metadata for key ${keyString(row, keys)} in '${table.tableName}'.`,
				{ table: table.tableName, operation: command.kind }
			)
		const rowIndex = target.rowIndex - 1
		if (command.kind === 'delete') {
			const cleared = table.columns.map(() => '')
			requests.push(
				gridRangeRequest(
					table.sheetId,
					rowIndex,
					rowIndex + 1,
					table.gridRange.startColumnIndex,
					table.gridRange.startColumnIndex + table.columns.length,
					[cleared]
				)
			)
			requests.push({
				deleteDeveloperMetadata: {
					dataFilters: [{ developerMetadataLookup: { metadataId: target.metadataId } }],
				},
			})
			completed.push({ ...row })
			continue
		}
		const patch =
			command.patch.kind === 'values'
				? filterPatch(command.patch.values)
				: evaluateCoordPatchExpr(command.patch.expr, row)
		const touched = Object.keys(patch).filter((k) => patch[k] !== undefined)
		for (const k of touched)
			if (formulas.has(k))
				throw new SheetsError('FORMULA_CELL', `Refusing to overwrite formula column '${k}'.`, {
					table: table.tableName,
					column: k,
					operation: 'update',
				})
		if (touched.length === 0) {
			completed.push({ ...row })
			continue
		}
		const sparse = buildSparseUpdate(table, patch)
		requests.push(
			gridRangeRequest(
				table.sheetId,
				rowIndex,
				rowIndex + 1,
				table.gridRange.startColumnIndex,
				table.gridRange.startColumnIndex + table.columns.length,
				[sparse]
			)
		)
		completed.push({ ...row, ...patch })
	}
	assertBatchLimits(requests, command.kind, table.tableName)
	return { requests, affected: completed.length, rows: completed }
}

function matchRowsPure(
	rows: Record<string, unknown>[],
	command: CoordWriteCommand
): Record<string, unknown>[] {
	if (command.kind === 'insert') return []
	const match = command.match
	if (match.kind === 'expression') return rows.filter((r) => evaluateCoordMatchExpr(match.expr, r))
	const entries = Object.entries(match.values).filter((kv) => kv[1] !== undefined)
	if (entries.length === 0) return [...rows]
	return rows.filter((r) =>
		entries.every((kv) =>
			kv[1] === null ? r[kv[0]] === null : JSON.stringify(r[kv[0]]) === JSON.stringify(kv[1])
		)
	)
}

/** Pure atomic-batch builder from handler contributions (table-scoped, shared async/sync). */
function buildAtomicRequests(
	table: SheetsTableMeta,
	contributions: {
		cells?: CoordAtomicBatch['cells']
		companion?: CoordAtomicBatch['cells']
		metadata?: CoordAtomicBatch['metadata']
	}[]
): PlannedWrite {
	const requests: CoordNativeRequest[] = []
	const rowMin = table.gridRange.startRowIndex
	const rowMax = table.gridRange.endRowIndex + SHEETS_COORD_MAX_BATCH_REQUESTS
	const colMin = table.gridRange.startColumnIndex
	const colMax = table.gridRange.startColumnIndex + table.columns.length
	const assertInTable = (sheetId: number, rowIndex: number, columnIndex: number, what: string) => {
		if (sheetId !== table.sheetId)
			throw new SheetsError(
				'UNSUPPORTED_WRITE',
				`${what} targets sheet ${sheetId}, outside allowed table '${table.tableName}'.`,
				{ table: table.tableName, operation: 'sheets.atomicBatch' }
			)
		if (columnIndex < colMin || columnIndex >= colMax)
			throw new SheetsError(
				'UNSUPPORTED_WRITE',
				`${what} column ${columnIndex} outside allowed table '${table.tableName}'.`,
				{ table: table.tableName, operation: 'sheets.atomicBatch' }
			)
		if (rowIndex < rowMin || rowIndex > rowMax)
			throw new SheetsError(
				'UNSUPPORTED_WRITE',
				`${what} row ${rowIndex} outside allowed table '${table.tableName}'.`,
				{ table: table.tableName, operation: 'sheets.atomicBatch' }
			)
	}
	let contributed = 0
	for (const extra of contributions) {
		for (const c of extra.cells ?? []) {
			assertInTable(c.sheetId, c.rowIndex, c.columnIndex, 'handler cell')
			requests.push(
				gridRangeRequest(c.sheetId, c.rowIndex, c.rowIndex + 1, c.columnIndex, c.columnIndex + 1, [
					[c.value ?? ''],
				])
			)
			contributed++
		}
		for (const c of extra.companion ?? []) {
			assertInTable(c.sheetId, c.rowIndex, c.columnIndex, 'handler companion')
			requests.push(
				gridRangeRequest(c.sheetId, c.rowIndex, c.rowIndex + 1, c.columnIndex, c.columnIndex + 1, [
					[c.value ?? ''],
				])
			)
			contributed++
		}
		for (const m of extra.metadata ?? []) {
			assertInTable(m.sheetId, m.rowIndex - 1, colMin, 'handler metadata')
			requests.push({
				createDeveloperMetadata: {
					developerMetadata: {
						metadataKey: m.key,
						metadataValue: m.value,
						location: { row: m.rowIndex, sheetId: m.sheetId },
						visibility: 'DOCUMENT',
					},
				},
			})
			contributed++
		}
	}
	assertBatchLimits(requests, 'sheets.atomicBatch', table.tableName)
	return { requests, affected: contributed }
}

function filterPatch(values: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {}
	for (const [k, v] of Object.entries(values)) if (v !== undefined) out[k] = v
	return out
}

function reqCells(req: CoordNativeRequest): number {
	const rec = req as {
		updateCells?: { rows?: { values?: unknown[] }[] }
		appendCells?: { rows?: { values?: unknown[] }[] }
	}
	const rows = rec.updateCells?.rows ?? rec.appendCells?.rows
	if (!rows) return 0
	return rows.reduce((n, r) => n + (r.values?.length ?? 0), 0)
}

function assertBatchLimits(requests: CoordNativeRequest[], op: string, tableName?: string): void {
	if (requests.length > SHEETS_COORD_MAX_BATCH_REQUESTS)
		throw new SheetsError(
			'RESOURCE_LIMIT',
			`Planned batch of ${requests.length} requests exceeds the ${SHEETS_COORD_MAX_BATCH_REQUESTS} limit.`,
			{ table: tableName, operation: op }
		)
	let cellCount = 0
	for (const req of requests) cellCount += reqCells(req)
	if (cellCount > SHEETS_COORD_MAX_BATCH_CELLS)
		throw new SheetsError(
			'RESOURCE_LIMIT',
			`Planned batch of ${cellCount} cells exceeds the ${SHEETS_COORD_MAX_BATCH_CELLS} cell limit.`,
			{ table: tableName, operation: op }
		)
}

/**
 * Maintenance: plan deletion of expired receipt rows (bounded by the scan
 * window). Emits `deleteDimension` requests for contiguous expired row
 * blocks, bottom-up so earlier indices stay valid in the same batch; run the
 * requests through the coordinator's batch transport under the script lock
 * during a maintenance window. Reclaims rows so the receipt sheet stays
 * inside the scan window (see SHEETS_RECEIPT_SCAN_LIMIT).
 *
 * Trade-off: a pruned expired receipt is permanently forgotten — replaying
 * an id the host pruned is indistinguishable from a new operation. Receipts
 * normally remain until expiry and then return `reconciliation-required`;
 * only prune after client reconciliation windows have passed.
 */
export function pruneExpiredReceiptRequests(
	sheetId: number,
	rows: SheetsCell[][],
	now: number
): CoordNativeRequest[] {
	const expired: number[] = []
	rows.forEach((row, idx) => {
		const receipt = cellsToReceipt(row.map((c) => c.effectiveValue ?? c.formattedValue))
		if (receipt && receipt.expiresAt > 0 && receipt.expiresAt <= now) expired.push(idx)
	})
	const blocks: [number, number][] = []
	for (const idx of expired) {
		const last = blocks[blocks.length - 1]
		if (last && last[1] === idx) last[1] = idx + 1
		else blocks.push([idx, idx + 1])
	}
	return blocks.reverse().map(([startIndex, endIndex]) => ({
		deleteDimension: {
			range: { sheetId, dimension: 'ROWS', startIndex, endIndex },
		},
	}))
}
