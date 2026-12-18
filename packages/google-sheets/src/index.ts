// @linq.ts/google-sheets: native-table provider over an injected transport.

export type { GoogleApiClient } from './adapters'
export { wrapGoogleClient } from './adapters'
export { decodeCell } from './decode'
export { fetchDiscovery, resolveTable } from './discovery'
export type { SheetsErrorCode, SheetsErrorDetails, SheetsRetryability } from './errors'
export {
	cellAddress,
	isQuotaTransportError,
	mapTransportError,
	parseRetryAfterMs,
	redactTransportMessage,
	SheetsError,
	transportErrorDetails,
	withReadBackoff,
} from './errors'
export type { PreparedTableInfo } from './provider'
export {
	GoogleSheetsQueryable,
	GoogleSheetsStore,
	GoogleSheetsTable,
	GoogleSheetsTransaction,
} from './provider'
export type {
	SheetsAdmissionStore,
	SheetsCallBudget,
	SheetsQuotaKeys,
	SheetsRequestKind,
	SheetsReserveRequest,
	SheetsScheduleContext,
	SheetsSchedulerClock,
	SheetsSchedulerOptions,
	SheetsScheduleStatus,
	SheetsTryReserveResult,
} from './scheduling'
export {
	canBatchGridRanges,
	chargeSheetsCall,
	classifySheetsRetry,
	createSheetsCallBudget,
	createSheetsRequestScheduler,
	gridRangeCellCount,
	MemorySheetsAdmissionStore,
	markSheetsTransportScheduled,
	releaseSheetsCallBudget,
	SHEETS_MAX_BATCH_CELLS,
	SHEETS_MAX_BATCH_RANGES,
	SHEETS_SCHEDULER_DEFAULTS,
	SheetsRequestScheduler,
	SheetsScheduleCancelledError,
	SheetsScheduleDeadlineError,
	SheetsScheduleOverflowError,
	scheduleSheetsCall,
	sheetsBudgetRemaining,
	tryReserveSheetsAdmission,
	withSheetsCallAdmission,
} from './scheduling'
export { fetchTableRows, SheetsQueryable } from './source'
export type {
	GoogleSheetsDiagnostics,
	GoogleSheetsProviderOptions,
	SheetsCell,
	SheetsColumnMeta,
	SheetsColumnType,
	SheetsDateCodec,
	SheetsGridRange,
	SheetsRowLocation,
	SheetsRowMetadata,
	SheetsSpreadsheetMetadata,
	SheetsTableKeys,
	SheetsTableMeta,
	SheetsTransport,
	SheetsWriteOutcome,
} from './types'
export { SHEETS_ROW_METADATA_KEY } from './types'
