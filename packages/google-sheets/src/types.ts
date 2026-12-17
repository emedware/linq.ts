// Google Sheets provider shared types: native table metadata, grid cells,
// developer metadata, and the injected transport surface.
//
// Applications own auth (service-account sharing or user OAuth) and inject an
// authenticated transport. The provider never sees credentials.

/** Native column type reported by `spreadsheets.get` table metadata. */
export type SheetsColumnType =
	| 'TEXT'
	| 'NUMBER'
	| 'CURRENCY'
	| 'PERCENT'
	| 'BOOLEAN'
	| 'DROPDOWN'
	| 'DATE'
	| 'TIME'
	| 'DATE_TIME'
	| 'CHIP_UNSUPPORTED'
	| 'UNSPECIFIED'

/** One native column: name + declared type as reported by Sheets metadata. */
export interface SheetsColumnMeta {
	columnName: string
	columnType: SheetsColumnType
}

/** Resolved native table identity: stable IDs plus grid boundaries. */
export interface SheetsTableMeta {
	/** Stable native table ID (e.g. `tbl_abc123`). Never a row number. */
	tableId: string
	/** Display name used by `from(tableName)`. */
	tableName: string
	/** Numeric sheet ID the table lives on. */
	sheetId: number
	/** Title of the sheet the table lives on. */
	sheetTitle: string
	/** Ordered columns (header names + native types). */
	columns: SheetsColumnMeta[]
	/** Table grid range (header..data, excluding totals/footer rows). */
	gridRange: SheetsGridRange
	/** True when the table declares a totals/footer row (excluded from reads). */
	hasFooter: boolean
}

/** 0-based half-open grid range inside one sheet. */
export interface SheetsGridRange {
	sheetId: number
	startRowIndex: number
	endRowIndex: number
	startColumnIndex: number
	endColumnIndex: number
}

/** One cell as returned by `spreadsheets.values` / `getByDataFilter`. */
export interface SheetsCell {
	/** Unformatted value (`USER_ENTERED`/`UNFORMATTED_VALUE` semantics). */
	effectiveValue?: unknown
	/** Formatted/display value (locale rendering). */
	formattedValue?: string | null
	/** Formula expression when the cell holds one (e.g. `=A2*B2`). */
	formula?: string | null
	/** True when the API reports a cell error (`#DIV/0!`, `#N/A`, ...). */
	error?: string | null
}

/** Row locate result: developer-metadata ID plus grid coordinates. */
export interface SheetsRowLocation {
	/** Opaque row metadata ID (developer metadata `metadataId`). */
	metadataId: number
	/** Grid position the metadata is currently associated with. */
	rowIndex: number
	sheetId: number
}

/** Compact namespace the provider uses for row-identity developer metadata. */
export const SHEETS_ROW_METADATA_KEY = 'linq.ts/row-id'

/** Value metadata entry attached to one row (table-scoped identity). */
export interface SheetsRowMetadata {
	metadataId: number
	key: string
	value: string
	rowIndex: number
	sheetId: number
}

/** Narrow injected transport: metadata discovery, grid reads, filtered
 * reads/writes, append, and developer-metadata lifecycle. Auth lives in the
 * injected implementation; this surface never carries credentials. */
export interface SheetsTransport {
	/** Native table metadata for the whole spreadsheet (`spreadsheets.get`). */
	getSpreadsheetMetadata(spreadsheetId: string): Promise<SheetsSpreadsheetMetadata>
	/** Raw grid values for a table range (effective + formatted + formulas).
	 * Optional per-call abort signal (last param): transports that support
	 * cancellation forward it to fetch; others may ignore it. */
	readGridValues(
		spreadsheetId: string,
		range: SheetsGridRange,
		signal?: AbortSignal
	): Promise<{ values: SheetsCell[][] }>
	/**
	 * Optional native multi-range read batch (`getByDataFilter` with several
	 * data filters): one read admission, per-range results in order. Only
	 * for compatible same-spreadsheet ranges in the same dispatch turn;
	 * never across a write/freshness barrier.
	 */
	readGridValuesBatch?(
		spreadsheetId: string,
		ranges: readonly SheetsGridRange[]
	): Promise<{ values: SheetsCell[][] }[]>
	/** Rows addressed through row-identity developer metadata. */
	readByMetadata(
		spreadsheetId: string,
		metadataIds: readonly number[]
	): Promise<{ rows: { metadataId: number; cells: SheetsCell[]; rowIndex: number }[] }>
	/** Write sparse values to metadata-addressed rows (skip = null entries). */
	updateByMetadata(
		spreadsheetId: string,
		updates: { metadataId: number; values: (unknown | null)[] }[]
	): Promise<{ updated: number }>
	/** Append through a native table identity (`AppendCellsRequest.tableId`). */
	appendToTable(
		spreadsheetId: string,
		tableId: string,
		values: (unknown | null)[],
		sheetId?: number
	): Promise<{ appendedRowIndex: number | null }>
	/** Attach row-identity metadata after append / during preparation. */
	createRowMetadata(
		spreadsheetId: string,
		entries: { rowIndex: number; sheetId: number; value: string }[]
	): Promise<{ ids: number[] }>
	/** Remove stale row metadata (explicit maintenance / reconciliation). */
	deleteRowMetadata(spreadsheetId: string, metadataIds: readonly number[]): Promise<void>
	/** Locate row metadata by table-scoped identity values. */
	findRowMetadata(
		spreadsheetId: string,
		key: string,
		values: readonly string[]
	): Promise<SheetsRowMetadata[]>
}

/** Optional marker a transport sets when a scheduler already owns retries
 * for every actual request, so provider helpers must not add a second
 * retry loop (one retry owner per request). */
export interface SheetsScheduledTransportMarker {
	readonly sheetsScheduled?: true
}

/** Spreadsheet-level metadata snapshot returned by the transport. */
export interface SheetsSpreadsheetMetadata {
	tables: SheetsTableMeta[]
}

/** Declared logical key for one writable table (native column names). */
export interface SheetsTableKeys {
	tableName: string
	keys: string[]
}

/** Provider-level options for table keys + optional codecs. */
export interface GoogleSheetsProviderOptions {
	spreadsheetId: string
	/** Per-table logical keys. Writable tables MUST declare complete keys. */
	keys?: SheetsTableKeys[]
	/** Optional caller-supplied date/time codecs (shared or app-local). */
	dateCodec?: SheetsDateCodec | null
}

/** Date/time decoding contract: without a codec the provider preserves the
 * native serial value; codecs convert to caller-owned representations. */
export interface SheetsDateCodec {
	decode(kind: 'DATE' | 'TIME' | 'DATE_TIME', serial: number): unknown
	encode?(value: unknown): number | null
}

/** Diagnostics hook (tests spy on request counts / local evaluation). */
export interface GoogleSheetsDiagnostics {
	requests: { op: string; table?: string }[]
	evaluatedLocally: string[]
}

/** Structured partial/indeterminate write outcome. */
export interface SheetsWriteOutcome {
	completed: number
	failed: { metadataId?: number; message: string }[]
	/** True when the transport could not determine whether a mutation applied. */
	indeterminate: boolean
}
