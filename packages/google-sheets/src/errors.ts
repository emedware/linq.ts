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

/** Structured HTTP/Google failure details preserved on {@link SheetsError}.
 * Never carries credential material. */
export interface SheetsErrorDetails {
	/** HTTP status, when the transport reported one. */
	status?: number
	/** Structured Google error reason/status (e.g. `RATE_LIMIT_EXCEEDED`,
	 * `PERMISSION_DENIED`), when available. */
	googleReason?: string
	/** Server-supplied retry delay (Retry-After delta-seconds or HTTP-date), ms. */
	retryAfterMs?: number
	/** True when the rejection establishes that no mutation was applied. */
	definiteUncommitted?: boolean
}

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
		readonly retryability: SheetsRetryability = 'no-retry',
		/** Structured transport details (status / Google reason / Retry-After). */
		readonly details: SheetsErrorDetails = {}
	) {
		super(message)
	}
	/** HTTP status, when known. */
	get status(): number | undefined {
		return this.details.status
	}
	/** Server-supplied retry delay in ms, when a valid hint was present. */
	get retryAfterMs(): number | undefined {
		return this.details.retryAfterMs
	}
	/** Structured Google reason, when known. */
	get googleReason(): string | undefined {
		return this.details.googleReason
	}
}

/** Strip credential material from a transport failure message. */
export function redactTransportMessage(message: string): string {
	return message
		.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer <redacted>')
		.replace(/ya29\.[A-Za-z0-9._-]+/g, '<redacted-token>')
		.replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, '<redacted-key>')
}

const QUOTA_REASONS = new Set([
	'RATE_LIMIT_EXCEEDED',
	'QUOTA_EXCEEDED',
	'USER_RATE_LIMIT_EXCEEDED',
	'RATE_LIMITED',
])

/** Parse a Retry-After header value (delta-seconds or HTTP-date) to ms.
 * Malformed/negative values yield `undefined` (no hint). */
export function parseRetryAfterMs(
	value: string | null | undefined,
	nowMs: number
): number | undefined {
	if (value == null) return undefined
	const v = value.trim()
	if (!v) return undefined
	if (/^\d+$/.test(v)) {
		const ms = Number(v) * 1000
		return Number.isFinite(ms) && ms >= 0 ? ms : undefined
	}
	// Only plausible HTTP-dates (contains a day/month structure) are parsed;
	// arbitrary words Date.parse tolerates must not become hints.
	if (
		v.startsWith('-') ||
		!/\d/.test(v) ||
		!/(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|GMT|UTC|,|-)/.test(
			v
		)
	)
		return undefined
	const t = Date.parse(v)
	if (Number.isNaN(t)) return undefined
	const ms = t - nowMs
	return Math.max(ms, 0)
}

/** Extract structured details (status / Google reason / Retry-After / definite
 * uncommitted) from an unknown transport failure, without credentials. */
export function transportErrorDetails(err: unknown, nowMs = Date.now()): SheetsErrorDetails {
	const e = err as Record<string, unknown> | null
	const details: SheetsErrorDetails = {}
	if (err instanceof SheetsError && err.details) Object.assign(details, err.details)
	const status = (e as { status?: unknown })?.status ?? (e as { code?: unknown })?.code
	if (typeof status === 'number' && Number.isFinite(status)) details.status = status
	const reason =
		(e as { googleReason?: unknown })?.googleReason ??
		(e as { reason?: unknown })?.reason ??
		(e as { errorDetails?: { reason?: unknown } })?.errorDetails?.reason
	if (typeof reason === 'string' && reason) details.googleReason = reason
	const retryAfterMs =
		(e as { retryAfterMs?: unknown })?.retryAfterMs ??
		parseRetryAfterMs(
			typeof (e as { retryAfter?: unknown })?.retryAfter === 'string'
				? ((e as { retryAfter: string }).retryAfter as string)
				: null,
			nowMs
		)
	if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs >= 0)
		details.retryAfterMs = retryAfterMs
	const definite =
		(e as { definiteUncommitted?: unknown })?.definiteUncommitted ??
		(e as { definite?: unknown })?.definite
	if (definite === true) details.definiteUncommitted = true
	return details
}

/** True when the failure is a structured quota/rate-limit rejection. A 403
 * with a rate-limit Google reason is quota; a 403 PERMISSION_DENIED is not. */
export function isQuotaTransportError(err: unknown, details: SheetsErrorDetails): boolean {
	if (err instanceof SheetsError && err.code === 'QUOTA') return true
	const reason = details.googleReason?.toUpperCase()
	if (reason && QUOTA_REASONS.has(reason)) return true
	if (reason === 'PERMISSION_DENIED' || reason === 'AUTHENTICATION_FAILED') return false
	if (details.status === 429) return true
	if (details.status === 403) return false
	return false
}

/** Map a transport-level failure to a contextual SheetsError without leaking
 * secrets. Structured status/reason/Retry-After are preserved in `details`.
 * Quota classification uses structured signals (429 / rate-limit reason),
 * never a bare "quota" word (which must not declare a multi-step write
 * definitely uncommitted). */
export function mapTransportError(
	err: unknown,
	context: { spreadsheetId?: string; table?: string; operation?: string }
): SheetsError {
	if (err instanceof SheetsError) return err
	const raw = err instanceof Error ? err.message : String(err)
	const message = redactTransportMessage(raw)
	const details = transportErrorDetails(err)
	const { status } = details
	const reason = details.googleReason?.toUpperCase()
	if (isQuotaTransportError(err, details)) {
		return new SheetsError(
			'QUOTA',
			`Sheets quota exhausted (${context.operation ?? 'op'}): ${message}`,
			context,
			'safe-retry',
			details
		)
	}
	if (
		status === 401 ||
		status === 403 ||
		reason === 'PERMISSION_DENIED' ||
		reason === 'AUTHENTICATION_FAILED' ||
		(status === undefined && /auth|permission|credential/i.test(message))
	) {
		return new SheetsError(
			'AUTH',
			`Sheets authentication failed (${context.operation ?? 'op'}): ${message}`,
			context,
			'no-retry',
			details
		)
	}
	if (
		/timeout|econn|network|fetch failed|socket/i.test(message) ||
		status === 500 ||
		status === 502 ||
		status === 503 ||
		status === 504
	) {
		return new SheetsError(
			'NETWORK',
			`Sheets transport failed (${context.operation ?? 'op'}): ${message}`,
			context,
			'safe-retry',
			details
		)
	}
	// Structured quota-shaped message without a status (test fakes / opaque
	// transports): keep the historical quota mapping for bare 429 errors.
	if (status === undefined && /quota|rate.?limit/i.test(message)) {
		return new SheetsError(
			'QUOTA',
			`Sheets quota exhausted (${context.operation ?? 'op'}): ${message}`,
			context,
			'safe-retry',
			details
		)
	}
	return new SheetsError(
		'NETWORK',
		`Sheets request failed (${context.operation ?? 'op'}): ${message}`,
		context,
		'no-retry',
		details
	)
}

/**
 * Bounded exponential backoff for safe read retries (quota / transient 5xx).
 * Callers pass a classifier: retry only when `retryability === 'safe-retry'`
 * AND the operation is read-only (uncertain appends must never auto-retry).
 */
export async function withReadBackoff<T>(
	op: () => Promise<T>,
	options?: {
		maxAttempts?: number
		baseMs?: number
		isSafeRead?: boolean
		/** Random source in [0,1) for jitter (default Math.random). */
		random?: () => number
		/** Overall elapsed deadline for waits (ms); a hint beyond it terminates. */
		deadlineMs?: number
	}
): Promise<T> {
	const maxAttempts = options?.maxAttempts ?? 4
	const baseMs = options?.baseMs ?? 150
	const isSafeRead = options?.isSafeRead ?? true
	const random = options?.random ?? Math.random
	const deadlineAt = options?.deadlineMs
		? Date.now() + options.deadlineMs
		: Number.POSITIVE_INFINITY
	let last: unknown = null
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		try {
			return await op()
		} catch (err) {
			last = err
			const mapped = err instanceof SheetsError ? err : null
			const retryable = isSafeRead && mapped !== null && mapped.retryability === 'safe-retry'
			if (!retryable || attempt === maxAttempts) throw err
			const exponential = Math.min(baseMs * 2 ** (attempt - 1), 2000)
			const jittered = exponential + Math.floor(random() * exponential * 0.25)
			const hint = mapped?.retryAfterMs
			const delay = hint !== undefined ? Math.max(jittered, hint) : jittered
			if (Date.now() + delay > deadlineAt) throw err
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
