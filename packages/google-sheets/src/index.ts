// @linq.ts/google-sheets: native-table provider over an injected transport.

export type { GoogleApiClient } from './adapters'
export { wrapGoogleClient } from './adapters'
export { decodeCell } from './decode'
export { fetchDiscovery, resolveTable } from './discovery'
export type { SheetsErrorCode, SheetsRetryability } from './errors'
export {
	cellAddress,
	mapTransportError,
	redactTransportMessage,
	SheetsError,
	withReadBackoff,
} from './errors'
export type { PreparedTableInfo } from './provider'
export {
	GoogleSheetsQueryable,
	GoogleSheetsStore,
	GoogleSheetsTable,
	GoogleSheetsTransaction,
} from './provider'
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
