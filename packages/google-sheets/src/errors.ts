// Error taxonomy for the Google Sheets provider: every failure carries
// spreadsheet/table/column/cell context and a retryability verdict.
// Credential material never appears in messages.

/** Machine-readable Sheets provider error codes. */
export type SheetsErrorCode =
	| 'TABLE_NOT_FOUND'
	| 'DUPLICATE_TABLE'
	| 'INVALID_SCHEMA'
	| 'DECODING'
	| 'UNSUPPORTED_COLUMN'
	| 'MISSING_KEY'
	| 'DUPLICATE_KEY'
	| 'MISSING_METADATA'
	| 'AMBIGUOUS_METADATA'
	| 'KEY_MISMATCH'
	| 'STALE_TARGET'
	| 'MISSING_TARGET'
	| 'FORMULA_CELL'
	| 'UNSUPPORTED_WRITE'
	| 'UNSUPPORTED_TRANSACTION'
	| 'UNSUPPORTED_VERSIONED'
	| 'QUOTA'
	| 'AUTH'
	| 'NETWORK'
	| 'INDETERMINATE'
	| 'RESOURCE_LIMIT'

/** Whether the operation may be retried by the caller. */
export type SheetsRetryability = 'safe-retry' | 'no-retry' | 'indeterminate'

/** Contextual provider error (operation + spreadsheet/table/column/cell). */
export class SheetsError extends Error {
	override name = 'SheetsError'
	constructor(
		readonly code: SheetsErrorCode,
		message: string,
		readonly context: {
			spreadsheetId?: string
			table?: string
			column?: string
			cell?: string
			operation?: string
		} = {},
		readonly retryability: SheetsRetryability = 'no-retry'
	) {
		super(message)
	}
}

/** Strip credential material from a transport failure message. */
export function redactTransportMessage(message: string): string {
	return message
		.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer <redacted>')
		.replace(/ya29\.[A-Za-z0-9._-]+/g, '<redacted-token>')
		.replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, '<redacted-key>')
}

/** Map a transport-level failure to a contextual SheetsError without leaking
 * secrets. `status` drives quota/auth/network discrimination. */
export function mapTransportError(
	err: unknown,
	context: { spreadsheetId?: string; table?: string; operation?: string }
): SheetsError {
	if (err instanceof SheetsError) return err
	const raw = err instanceof Error ? err.message : String(err)
	const message = redactTransportMessage(raw)
	const status = (err as { status?: number })?.status ?? (err as { code?: number })?.code ?? null
	if (status === 401 || status === 403 || /auth|permission|credential/i.test(message)) {
		return new SheetsError(
			'AUTH',
			`Sheets authentication failed (${context.operation ?? 'op'}): ${message}`,
			context,
			'no-retry'
		)
	}
	if (status === 429 || /quota|rate.?limit|429/i.test(message)) {
		return new SheetsError(
			'QUOTA',
			`Sheets quota exhausted (${context.operation ?? 'op'}): ${message}`,
			context,
			'safe-retry'
		)
	}
	if (
		/timeout|econn|network|fetch failed|socket/i.test(message) ||
		status === 500 ||
		status === 503
	) {
		return new SheetsError(
			'NETWORK',
			`Sheets transport failed (${context.operation ?? 'op'}): ${message}`,
			context,
			'safe-retry'
		)
	}
	return new SheetsError(
		'NETWORK',
		`Sheets request failed (${context.operation ?? 'op'}): ${message}`,
		context,
		'no-retry'
	)
}

/**
 * Bounded exponential backoff for safe read retries (quota / transient 5xx).
 * Callers pass a classifier: retry only when `retryability === 'safe-retry'`
 * AND the operation is read-only (uncertain appends must never auto-retry).
 */
export async function withReadBackoff<T>(
	op: () => Promise<T>,
	options?: { maxAttempts?: number; baseMs?: number; isSafeRead?: boolean }
): Promise<T> {
	const maxAttempts = options?.maxAttempts ?? 4
	const baseMs = options?.baseMs ?? 150
	const isSafeRead = options?.isSafeRead ?? true
	let last: unknown = null
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		try {
			return await op()
		} catch (err) {
			last = err
			const mapped = err instanceof SheetsError ? err : null
			const retryable = isSafeRead && mapped !== null && mapped.retryability === 'safe-retry'
			if (!retryable || attempt === maxAttempts) throw err
			const delay = Math.min(baseMs * 2 ** (attempt - 1), 2000)
			await new Promise((r) => setTimeout(r, delay))
		}
	}
	throw last
}

/** Cell address helper for error context (`B3`-style within the sheet). */
export function cellAddress(columnIndex: number, rowIndex: number): string {
	let col = ''
	let n = columnIndex
	do {
		col = String.fromCharCode(65 + (n % 26)) + col
		n = Math.floor(n / 26) - 1
	} while (n >= 0)
	return `${col}${rowIndex + 1}`
}
