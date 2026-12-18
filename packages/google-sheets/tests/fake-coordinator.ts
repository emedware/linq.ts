// Deterministic fake coordinator: in-process Apps Script endpoint double.
// One shared FakeScriptLock serializes two "users"/tabs exactly like the
// deployed script lock; a controllable hold makes contention deterministic.
import type { CoordRequest, CoordResponse, SheetsCoordinationTransport } from '../src/coordination'
import { SHEETS_RECEIPT_SHEET } from '../src/coordination'
import type { CoordScriptLock } from '../src/coordination-engine'
import {
	type CoordBatchTransport,
	type CoordNativeRequest,
	type CoordSyncBatchTransport,
	type CoordSyncSheetsTransport,
	MemoryCoordReceiptStore,
	RECEIPT_SCHEMA_COLUMNS,
	SheetsCoordinator,
	SheetsCoordReceiptStore,
} from '../src/coordination-engine'
import type { FakeSheetsTransport } from './fake-transport'

/** Script lock double with a deterministic contention gate. */
export class FakeScriptLock implements CoordScriptLock {
	private held = false
	private holdUntil: Promise<void> | null = null
	private releaseFn: (() => void) | null = null
	tryLockCalls: number[] = []
	tryLock(timeoutMs: number): boolean {
		this.tryLockCalls.push(timeoutMs)
		// Bounded wait: poll the hold gate until released or the configured
		// timeout elapses (mirrors Apps Script tryLock semantics).
		const deadline = Date.now() + Math.max(0, timeoutMs)
		while (this.held) {
			if (Date.now() >= deadline) return false
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
		}
		this.held = true
		return true
	}
	releaseLock(): void {
		this.held = false
		this.releaseFn?.()
		this.releaseFn = null
		this.holdUntil = null
	}
	hasLock(): boolean {
		return this.held
	}
	/** Hold the lock until `releaseHold()` is called (deterministic busy tests). */
	hold(): void {
		this.held = true
		this.holdUntil = new Promise<void>((r) => {
			this.releaseFn = r
		})
		void this.holdUntil
	}
	releaseHold(): void {
		this.releaseLock()
	}
	get isHeld(): boolean {
		return this.held
	}
}

/** Batch transport over the fake grids; failure injection for indeterminate tests. */
export class FakeBatchTransport implements CoordBatchTransport, CoordSyncBatchTransport {
	failNext: Error | null = null
	calls: CoordNativeRequest[][] = []
	constructor(private fake: FakeSheetsTransport) {}
	async batchUpdate(_spreadsheetId: string, requests: CoordNativeRequest[]): Promise<unknown> {
		this.calls.push(requests)
		if (this.failNext) {
			const e = this.failNext
			this.failNext = null
			throw e
		}
		this.fake.applyNativeBatchForTest(requests as never)
		return {}
	}
	/** Synchronous native batch (Apps Script doPost path). */
	batchUpdateSync(_spreadsheetId: string, requests: CoordNativeRequest[]): unknown {
		this.calls.push(requests)
		if (this.failNext) {
			const e = this.failNext
			this.failNext = null
			throw e
		}
		this.fake.applyNativeBatchForTest(requests as never)
		return {}
	}
	async readGridValuesBySheetId(
		_spreadsheetId: string,
		sheetId: number,
		startRowIndex: number,
		endRowIndex: number,
		startColumnIndex: number,
		endColumnIndex: number
	) {
		return this.fake.readWindowForTest(
			sheetId,
			startRowIndex,
			endRowIndex,
			startColumnIndex,
			endColumnIndex
		)
	}
	readGridValuesBySheetIdSync(
		spreadsheetId: string,
		sheetId: number,
		startRowIndex: number,
		endRowIndex: number,
		startColumnIndex: number,
		endColumnIndex: number
	) {
		return this.fake.readGridValuesSyncLeft(spreadsheetId, {
			sheetId,
			startRowIndex,
			endRowIndex,
			startColumnIndex,
			endColumnIndex,
		})
	}
}

/** Transport adapter: browser client -> SheetsCoordinator.handle. */
export class FakeCoordinatorTransport implements SheetsCoordinationTransport {
	constructor(private coordinator: SheetsCoordinator) {}
	async call(request: CoordRequest): Promise<CoordResponse> {
		return this.coordinator.handle(request)
	}
}

/** Synchronous Sheets transport seams over the (sync-backed) fake grids. */
export class FakeSyncSheetsTransport implements CoordSyncSheetsTransport {
	constructor(private fake: FakeSheetsTransport) {}
	getSpreadsheetMetadataSync(spreadsheetId: string) {
		return this.fake.getSpreadsheetMetadataSyncLeft(spreadsheetId)
	}
	readGridValuesSync(spreadsheetId: string, range: never) {
		return this.fake.readGridValuesSyncLeft(spreadsheetId, range as never)
	}
	readByMetadataSync(spreadsheetId: string, metadataIds: readonly number[]) {
		return this.fake.readByMetadataSyncLeft(spreadsheetId, metadataIds)
	}
	findRowMetadataSync(spreadsheetId: string, key: string, values: readonly string[]) {
		return this.fake.findRowMetadataSyncLeft(spreadsheetId, key, values)
	}
	createRowMetadataSync(
		spreadsheetId: string,
		entries: { rowIndex: number; sheetId: number; value: string }[]
	) {
		return this.fake.createRowMetadataSyncLeft(spreadsheetId, entries)
	}
	deleteRowMetadataSync(spreadsheetId: string, metadataIds: readonly number[]): void {
		this.fake.deleteRowMetadataSyncLeft(spreadsheetId, metadataIds)
	}
}

/** Capture current fake tables for sync discovery (fake state is sync-backed). */
export async function primeSyncTables(fake: FakeSheetsTransport): Promise<void> {
	await fake.getSpreadsheetMetadata(fake.spreadsheetId)
}

/** Build a full fake endpoint stack over one fake spreadsheet. */
export function createFakeCoordinator(
	fake: FakeSheetsTransport,
	opts?: {
		lockTimeoutMs?: number
		statusCells?: string[]
		tamperStatus?: boolean
		receipts?: 'memory' | 'sheets'
		resolveAuthorizationNamespace?: () => string | null
		maxScanRows?: number
		handlers?: Readonly<Record<string, import('../src/coordination-engine').CoordTrustedHandler>>
	}
) {
	const lock = new FakeScriptLock()
	const batch = new FakeBatchTransport(fake)
	const receiptSheetId = fake.ensureSheetForTest(SHEETS_RECEIPT_SHEET, [...RECEIPT_SCHEMA_COLUMNS])
	const receipts =
		opts?.receipts === 'memory'
			? new MemoryCoordReceiptStore()
			: new SheetsCoordReceiptStore({
					transport: fake,
					batch,
					receiptSheetId: async () => receiptSheetId,
					receiptSheetIdSync: () => receiptSheetId,
					maxScanRows: opts?.maxScanRows,
				})
	const statusCells = opts?.statusCells ?? []
	const syncTransport = new FakeSyncSheetsTransport(fake)
	const coordinator = new SheetsCoordinator({
		transport: fake,
		batch,
		syncTransport,
		syncBatch: batch,
		lock,
		allowedSpreadsheetIds: [fake.spreadsheetId],
		handlers: opts?.handlers,
		resolveAuthorizationNamespace: opts?.resolveAuthorizationNamespace,
		receipts,
		lockTimeoutMs: opts?.lockTimeoutMs ?? 50,
		status: {
			writeCells: (cells) => {
				if (!opts?.tamperStatus) {
					statusCells.length = 0
					statusCells.push(...cells)
				}
			},
			clearMatching: (operationId) => {
				const first = statusCells[0] ?? ''
				if (first === `linq.ts-coordination:${operationId}`) statusCells.length = 0
			},
			readCells: () => [...statusCells],
		},
	})
	return {
		coordinator,
		lock,
		batch,
		receipts,
		receiptSheetId,
		syncTransport,
		transport: new FakeCoordinatorTransport(coordinator),
		statusCells,
	}
}
