// `@linq.ts/google-sheets/scheduling` — browser-compatible quota scheduling.
// Imports only `./errors` + `./scheduling`: no provider store, no LINQ
// execution, no server handlers, no database drivers. Direct transports,
// coordination clients, and cache clients can share one injected instance
// without importing each other.

export type { SheetsErrorDetails } from './errors'
export { isQuotaTransportError, parseRetryAfterMs, transportErrorDetails } from './errors'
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
