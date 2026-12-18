// `@linq.ts/google-sheets/coordination` — browser-capable coordinator
// client + contracts (add-sheets-write-coordination).
//
// The coordinator endpoint is the single server authority for participating
// application writers of one spreadsheet: it serializes whole operations
// (discovery, preflight reads, mutation, result capture) under one Apps
// Script lock. Human editors and writers that bypass the endpoint remain
// external concurrent activity — coordination never claims isolation from
// them. Status cells are advisory diagnostics, never lock authority.
//
// This entry imports no provider store, no Apps Script globals, and no
// server setup code; the direct-LINQ integration lives in
// `./coordinated-provider` and the deployable script in
// `./coordination-server`.

import {
	createDurableBatchEnvelope,
	DurableOutcomeExpiredError,
	serializeDurablePayload,
} from '@linq.ts/core/durable-batches'
import {
	DbAtom,
	DbCollection,
	type DbObject,
	DbObject as DbObjectValue,
	DbOperator,
	type DbValue,
	DbVariable,
	parseObject,
	parsePredicate,
} from '@linq.ts/core/provide'
import { redactTransportMessage } from './errors'

/** Serializable expression node (the shared IR wire form). */
export type CoordExpr =
	| { kind: 'atom'; value: number | string | boolean | null }
	| { kind: 'variable'; name: string }
	| { kind: 'collection'; receiver: 'array' | 'set'; values: (number | string | boolean | null)[] }
	| { kind: 'object'; properties: Record<string, CoordExpr> }
	| { kind: 'operator'; operator: string; operands: CoordExpr[] }

/** Coordinator operation kinds accepted by the fixed endpoint handlers. */
export type CoordOperationKind =
	| 'sheets.write'
	| 'sheets.prepareTable'
	| 'sheets.atomicBatch'
	| 'sheets.receiptQuery'

/** Match: exact-value partial object, or a compiled predicate IR. */
export type CoordMatch =
	| { kind: 'partial'; values: Record<string, unknown> }
	| { kind: 'expression'; expr: CoordExpr }

/** Patch: exact values, or a compiled object-expression IR evaluated per row. */
export type CoordPatch =
	| { kind: 'values'; values: Record<string, unknown> }
	| { kind: 'expression'; expr: CoordExpr }

/** Validated, serializable write command sent to the coordinator. */
export type CoordWriteCommand =
	| { kind: 'insert'; rows: Record<string, unknown>[] }
	| {
			kind: 'update'
			match: CoordMatch
			patch: CoordPatch
			expected?: 'one'
			allowFullTable?: boolean
	  }
	| { kind: 'delete'; match: CoordMatch; expected?: 'one'; allowFullTable?: boolean }

/** One cell write inside an atomic batch (trusted-handler seam). */
export interface CoordCellWrite {
	sheetId: number
	rowIndex: number
	columnIndex: number
	value: unknown | null
}

/** Developer-metadata creation inside an atomic batch. */
export interface CoordMetadataCreate {
	sheetId: number
	/** 1-based sheet row, matching the provider metadata convention. */
	rowIndex: number
	key: string
	value: string
}

/**
 * Atomic batch plan contributed by a trusted server handler (e.g. the
 * future cache adapter). The endpoint validates scope and limits, then
 * commits business cells, metadata, companion writes, and the durable
 * receipt in ONE native `spreadsheets.batchUpdate` request.
 *
 * Security: browser payloads NEVER carry raw cells/metadata/companion
 * here (validateCoordRequest rejects them as unauthorized). Those fields
 * are populated only by deployment-registered trusted handlers.
 */
export interface CoordAtomicBatch {
	/** Optional trusted-handler selector (name only; never writes). */
	handler?: string
	cells: CoordCellWrite[]
	metadata?: CoordMetadataCreate[]
	/** Trusted companion changes applied in the same native batch. */
	companion?: CoordCellWrite[]
}

/** Wire payload for one coordinator invocation. Serializable by construction. */
export interface CoordRequest {
	version: 1
	/** Stable request id (durable replay identity when supplied). */
	requestId: string
	operation: CoordOperationKind
	spreadsheetId: string
	tableName?: string
	/** Fingerprint of the original submission for a bound receipt lookup. */
	receiptFingerprint?: string
	/** Declared logical keys for the target table (server re-validates). */
	keys?: string[]
	command?: CoordWriteCommand
	batch?: CoordAtomicBatch
	/** Session label for the advisory status range. Validated/escaped server-side. */
	sessionLabel?: string
}

/** Finite outcome kinds the endpoint can return. */
export type CoordOutcomeKind =
	| 'ok'
	| 'busy'
	| 'quota-deferred'
	| 'definitely-failed'
	| 'indeterminate'
	| 'reconciliation-required'
	| 'unauthorized'
	| 'unsupported'
	| 'receipt'

/** Wire response from the coordinator endpoint. */
export interface CoordResponse {
	version: 1
	requestId: string
	outcome: CoordOutcomeKind
	affected?: number
	rows?: Record<string, unknown>[]
	prepared?: number
	skipped?: number
	reconciled?: number
	/** Durable receipt state for `sheets.receiptQuery` / replayed requests. */
	receipt?: CoordReceipt | null
	message?: string
	/** True when the caller may safely retry (quota/backoff). Distinct from lock-busy: busy means lock contention with no mutation; retryable covers quota exhaustion before mutation. */
	retryable?: boolean
	/** Bounded quota deferral (definite uncommitted, no business lock held):
	 * retry after `retryAfterMs` (clamped by the client scheduler). Distinct
	 * from lock-busy (`busy`) and indeterminate mutation outcomes. */
	retryAfterMs?: number
	/** Quota scope that deferred (e.g. `read-quota` / `write-quota`). */
	quotaScope?: string
}

/** Durable terminal receipt stored beside the business writes (same native batch). */
export interface CoordReceipt {
	requestId: string
	/** Fingerprint of the exact submitted payload. */
	fingerprint: string
	outcome: 'ok' | 'definitely-failed'
	affected?: number
	rows?: Record<string, unknown>[]
	prepared?: number
	skipped?: number
	reconciled?: number
	createdAt: number
	/** After this, the receipt no longer authorizes replay (explicit reconciliation). */
	expiresAt: number
	/** Owning spreadsheet (set by the engine for Sheets-backed stores). */
	spreadsheetId?: string
	/** Internal server-resolved namespace, omitted from wire results. */
	authorizationNamespace?: string
}

/** Receipt sheet provisioned by standalone coordination setup. */
export const SHEETS_RECEIPT_SHEET = 'linq.ts-receipts'
/** Developer-metadata namespace for receipts. */
export const SHEETS_RECEIPT_METADATA_KEY = 'linq.ts/receipt'
/** Default receipt retention (24h) before explicit reconciliation is required. */
export const SHEETS_RECEIPT_TTL_MS = 24 * 60 * 60 * 1000
/** Default bounded lock wait (ms) applied by the endpoint. */
export const SHEETS_COORD_DEFAULT_LOCK_TIMEOUT_MS = 30_000
/** Maximum native requests per atomic batch. */
export const SHEETS_COORD_MAX_BATCH_REQUESTS = 500
/** Maximum cells per atomic batch. */
export const SHEETS_COORD_MAX_BATCH_CELLS = 50_000

/** Contextual coordinator failure distinguishing busy / definite / indeterminate. */
export class SheetsCoordinationError extends Error {
	override name = 'SheetsCoordinationError'
	/** Bounded quota deferral hint (definite uncommitted). */
	readonly retryAfterMs?: number
	readonly quotaScope?: string
	constructor(
		readonly outcome: Exclude<CoordOutcomeKind, 'ok' | 'receipt'>,
		message: string,
		readonly context: {
			requestId?: string
			spreadsheetId?: string
			table?: string
			operation?: string
		} = {},
		/** Wire retryability for a non-busy definite failure (quota/backoff). */
		private retryableFlag = false,
		extra?: { retryAfterMs?: number; quotaScope?: string }
	) {
		super(redactTransportMessage(message))
		this.retryAfterMs = extra?.retryAfterMs
		this.quotaScope = extra?.quotaScope
	}
	/** Busy timeouts made no mutation and may be retried by the caller; quota/backoff definite failures are also retryable. Quota deferral is definite-uncommitted and retryable. */
	get retryable(): boolean {
		return (
			this.outcome === 'busy' || this.outcome === 'quota-deferred' || this.retryableFlag === true
		)
	}
	/** True for a definite quota deferral before any mutation. */
	get quotaDeferred(): boolean {
		return this.outcome === 'quota-deferred'
	}
	/** The remote mutation may have applied; never blindly retry. */
	get indeterminate(): boolean {
		return this.outcome === 'indeterminate' || this.outcome === 'reconciliation-required'
	}
}

/** Injected authenticated transport to the deployed coordinator endpoint. */
export interface SheetsCoordinationTransport {
	call(request: CoordRequest): Promise<CoordResponse>
}

/** Options for {@link SheetsCoordinationClient}. */
export interface SheetsCoordinationClientOptions {
	spreadsheetId: string
	transport: SheetsCoordinationTransport
	sessionLabel?: string
	makeRequestId?: () => string
	now?: () => number
	/** Optional endpoint-level scheduler: keeps the caller promise pending
	 * through bounded server quota deferrals under one deadline/retry
	 * policy. The endpoint alone accounts for Google API usage. */
	scheduler?: {
		schedule<T>(
			op: () => Promise<T>,
			ctx: {
				kind: 'read' | 'write'
				operation?: string
				replaySafe?: boolean
				cost?: number
				charge?: boolean
				deadlineMs?: number
				maxAttempts?: number
			}
		): Promise<T>
	}
	/** Overall client deadline for deferral retries in ms (default 120000). */
	deadlineMs?: number
	/** Max endpoint attempts inside one client call (default 8). */
	maxEndpointAttempts?: number
}

function coordUnsupported(message: string): SheetsCoordinationError {
	return new SheetsCoordinationError('unsupported', message, { operation: 'coordination' })
}

let coordSeq = 0
function defaultRequestId(now: number): string {
	coordSeq = (coordSeq + 1) % Number.MAX_SAFE_INTEGER
	return `coord-${now.toString(36)}-${coordSeq.toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Fingerprint of a serialized payload; durable replay identity. Two-lane
 * FNV-1a (64-bit output) — collision resistance is a safety feature here:
 * a collision would treat a different payload as an exact replay. */
/**
 * Canonical fingerprint of a coordinator request's identity-bearing
 * fields (operation, spreadsheet scope, table, keys, command, handler).
 * Client lookup validation and server replay share this exact binding:
 * a receipt is only valid for the submission whose fingerprint matches.
 */
export function coordRequestFingerprint(request: CoordRequest): string {
	return coordFingerprint(
		JSON.stringify({
			operation: request.operation,
			spreadsheetId: request.spreadsheetId,
			tableName: request.tableName,
			keys: request.keys,
			command: request.command,
			batch: request.batch
				? {
						handler: request.batch.handler ?? null,
						cells: request.operation === 'sheets.atomicBatch' ? [] : request.batch.cells,
					}
				: undefined,
		})
	)
}

export function coordFingerprint(payloadJson: string): string {
	let h1 = 0x811c9dc5
	let h2 = 0x01000193
	for (let i = 0; i < payloadJson.length; i++) {
		const c = payloadJson.charCodeAt(i)
		h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
		h2 = Math.imul(h2 ^ (c + i), 0x811c9dc5) >>> 0
	}
	return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')
}

/** Operators the server may evaluate (never function source / eval). */
export const COORD_OPERATORS: ReadonlySet<string> = new Set([
	'=',
	'!=',
	'<',
	'>',
	'<=',
	'>=',
	'&&',
	'||',
	'!',
	'+',
	'-',
	'*',
	'/',
	'%',
	'??',
	'?:',
	'isNull',
	'isNotNull',
	'isEmpty',
	'isNullOrEmpty',
	'contains',
	'startsWith',
	'endsWith',
	'toUpperCase',
	'toLowerCase',
	'trim',
	'length',
	'substring',
	'indexOf',
	'replace',
	'concat',
	'floor',
	'ceil',
	'round',
	'abs',
	'like',
	'includes',
])

/** Serialize a core DbValue/DbObject IR node to the wire CoordExpr form. */
export function serializeCoordExpr(node: DbValue | DbObject<unknown>): CoordExpr {
	if (node instanceof DbAtom) {
		const v = node.value as unknown
		if (v !== null && typeof v !== 'number' && typeof v !== 'string' && typeof v !== 'boolean')
			throw new SheetsCoordinationError(
				'unsupported',
				`Unsupported literal in coordinated expression: ${typeof v}.`,
				{ operation: 'serializeCoordExpr' }
			)
		return { kind: 'atom', value: v as number | string | boolean | null }
	}
	if (node instanceof DbVariable) {
		if (node.name.startsWith('__') || node.name.includes('.'))
			throw new SheetsCoordinationError(
				'unsupported',
				`Scoped column '${node.name}' is not supported in coordinated writes.`,
				{ operation: 'serializeCoordExpr' }
			)
		return { kind: 'variable', name: node.name }
	}
	if (node instanceof DbCollection)
		return { kind: 'collection', receiver: node.receiver, values: [...node.values] }
	if (node instanceof DbObjectValue) {
		const properties: Record<string, CoordExpr> = {}
		for (const [k, v] of Object.entries(node.properties))
			properties[k] = serializeCoordExpr(v as DbValue)
		return { kind: 'object', properties }
	}
	if (node instanceof DbOperator)
		return {
			kind: 'operator',
			operator: node.operator,
			operands: node.operands.map((o) => serializeCoordExpr(o as DbValue)),
		}
	throw new SheetsCoordinationError('unsupported', 'Unsupported expression node shape.', {
		operation: 'serializeCoordExpr',
	})
}

/** Validate a wire CoordExpr (depth/node budgets, operator allowlist). */
export function validateCoordExpr(expr: CoordExpr, path = 'expr', depth = 0): CoordExpr {
	if (depth > 32) throw coordUnsupported(`expression nesting too deep at ${path}.`)
	if (expr === null || typeof expr !== 'object') throw coordUnsupported(`invalid node at ${path}.`)
	switch (expr.kind) {
		case 'atom': {
			const v = expr.value as unknown
			if (v !== null && typeof v !== 'number' && typeof v !== 'string' && typeof v !== 'boolean')
				throw coordUnsupported(`invalid literal at ${path}.`)
			return expr
		}
		case 'variable':
			if (
				typeof expr.name !== 'string' ||
				!expr.name ||
				expr.name.startsWith('__') ||
				expr.name.includes('.')
			)
				throw coordUnsupported(`invalid column reference at ${path}.`)
			return expr
		case 'collection':
			if (
				(expr.receiver !== 'array' && expr.receiver !== 'set') ||
				!Array.isArray(expr.values) ||
				expr.values.length > 10_000 ||
				expr.values.some(
					(v) =>
						v !== null && typeof v !== 'number' && typeof v !== 'string' && typeof v !== 'boolean'
				)
			)
				throw coordUnsupported(`invalid collection at ${path}.`)
			return expr
		case 'object': {
			const properties: Record<string, CoordExpr> = {}
			for (const [k, v] of Object.entries(expr.properties ?? {}))
				properties[k] = validateCoordExpr(v, `${path}.${k}`, depth + 1)
			return { kind: 'object', properties }
		}
		case 'operator': {
			if (!COORD_OPERATORS.has(expr.operator))
				throw coordUnsupported(`unsupported operator '${expr.operator}' at ${path}.`)
			if (!Array.isArray(expr.operands) || expr.operands.length === 0 || expr.operands.length > 8)
				throw coordUnsupported(`invalid operand list at ${path}.`)
			return {
				kind: 'operator',
				operator: expr.operator,
				operands: expr.operands.map((o, i) => validateCoordExpr(o, `${path}[${i}]`, depth + 1)),
			}
		}
		default:
			throw coordUnsupported(`unknown expression kind at ${path}.`)
	}
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Serialize a `Match` (partial object or predicate function) to wire form. */
export function serializeCoordMatch(match: unknown): CoordMatch {
	if (typeof match === 'function') {
		let parsed: DbValue
		try {
			parsed = parsePredicate(match as (row: never) => boolean)
		} catch (e) {
			throw new SheetsCoordinationError(
				'unsupported',
				`Coordinated match predicate is not compilable: ${(e as Error).message}. Inline literals or use a partial-object match.`,
				{ operation: 'serializeCoordMatch' }
			)
		}
		return { kind: 'expression', expr: validateCoordExpr(serializeCoordExpr(parsed)) }
	}
	if (isPlainRecord(match)) {
		const values: Record<string, unknown> = {}
		for (const [k, v] of Object.entries(match)) if (v !== undefined) values[k] = v
		return { kind: 'partial', values }
	}
	throw new SheetsCoordinationError(
		'unsupported',
		'Coordinated match must be a partial object or a compilable predicate.',
		{ operation: 'serializeCoordMatch' }
	)
}

/** Serialize a `Patch` (partial object or row function) to wire form. */
export function serializeCoordPatch(patch: unknown): CoordPatch {
	if (typeof patch === 'function') {
		let parsed: DbObject<unknown>
		try {
			parsed = parseObject(patch as (row: never) => Record<string, unknown>)
		} catch (e) {
			throw new SheetsCoordinationError(
				'unsupported',
				`Coordinated patch function is not compilable: ${(e as Error).message}. Use a partial-object patch.`,
				{ operation: 'serializeCoordPatch' }
			)
		}
		return { kind: 'expression', expr: validateCoordExpr(serializeCoordExpr(parsed)) }
	}
	if (isPlainRecord(patch)) {
		const values: Record<string, unknown> = {}
		for (const [k, v] of Object.entries(patch)) if (v !== undefined) values[k] = v
		return { kind: 'values', values }
	}
	throw new SheetsCoordinationError(
		'unsupported',
		'Coordinated patch must be a partial object or a compilable patch function.',
		{ operation: 'serializeCoordPatch' }
	)
}

/** Validate + normalize a wire write command before dispatch (no mutation yet). */
export function validateCoordCommand(command: CoordWriteCommand): CoordWriteCommand {
	if (!command || typeof command !== 'object') throw coordUnsupported('missing write command.')
	if (command.kind === 'insert') {
		if (!Array.isArray(command.rows) || command.rows.length === 0)
			throw coordUnsupported('insert requires at least one row.')
		serializeDurablePayload(command.rows)
		return command
	}
	if (command.kind === 'update' || command.kind === 'delete') {
		const match = command.match as CoordMatch | undefined
		if (!match || (match.kind !== 'partial' && match.kind !== 'expression'))
			throw coordUnsupported(`${command.kind} requires a supported match.`)
		if (match.kind === 'expression') validateCoordExpr(match.expr)
		if (command.kind === 'update') {
			const patch = command.patch as CoordPatch | undefined
			if (!patch || (patch.kind !== 'values' && patch.kind !== 'expression'))
				throw coordUnsupported('update requires a supported patch.')
			if (patch.kind === 'expression') validateCoordExpr(patch.expr)
		}
		return command
	}
	throw coordUnsupported(
		`unsupported coordinated write kind '${String((command as { kind?: unknown }).kind)}'.`
	)
}

/** Validate a wire request envelope (fixed handlers only — no arbitrary requests). */
export function validateCoordRequest(request: CoordRequest): CoordRequest {
	if (!request || typeof request !== 'object')
		throw coordUnsupported('missing coordinator request.')
	if (request.version !== 1) throw coordUnsupported('unsupported coordinator protocol version.')
	if (typeof request.requestId !== 'string' || !request.requestId)
		throw coordUnsupported('coordinator request requires a requestId.')
	if (typeof request.spreadsheetId !== 'string' || !request.spreadsheetId)
		throw coordUnsupported('coordinator request requires a spreadsheetId.')
	const ops: CoordOperationKind[] = [
		'sheets.write',
		'sheets.prepareTable',
		'sheets.atomicBatch',
		'sheets.receiptQuery',
	]
	if (!ops.includes(request.operation))
		throw coordUnsupported(`unsupported coordinator operation '${String(request.operation)}'.`)
	if (
		(request.operation === 'sheets.write' ||
			request.operation === 'sheets.prepareTable' ||
			request.operation === 'sheets.atomicBatch') &&
		!request.tableName
	)
		throw coordUnsupported(`${request.operation} requires a tableName.`)
	if (
		request.receiptFingerprint !== undefined &&
		(request.operation !== 'sheets.receiptQuery' ||
			typeof request.receiptFingerprint !== 'string' ||
			!request.receiptFingerprint ||
			request.receiptFingerprint.length > 128)
	)
		throw coordUnsupported('Invalid coordinator receipt fingerprint.')
	if (request.operation === 'sheets.write')
		validateCoordCommand(request.command as CoordWriteCommand)
	if (request.operation === 'sheets.atomicBatch') {
		// Trusted server seam only: a client payload may request handler
		// contributions for its (allowlisted) table, but must never carry
		// raw cells/metadata/companion writes — those are deployment-side
		// trusted code, not browser input.
		const b = request.batch
		if (
			b?.handler !== undefined &&
			(typeof b.handler !== 'string' || !b.handler || b.handler.length > 128)
		)
			throw coordUnsupported('atomicBatch handler must be a bounded handler name.')
		if (b) {
			const cells = (b as CoordAtomicBatch).cells?.length ?? 0
			const meta = (b as CoordAtomicBatch).metadata?.length ?? 0
			const companion = (b as CoordAtomicBatch).companion?.length ?? 0
			if (cells > 0 || meta > 0 || companion > 0)
				throw new SheetsCoordinationError(
					'unauthorized',
					'Client atomicBatch payloads must not carry cells/metadata/companion writes; those are trusted server-handler contributions.',
					{ operation: 'sheets.atomicBatch' }
				)
		}
	}
	return request
}

/**
 * Sanitize a session label for the advisory status range: printable ASCII
 * only, no leading formula characters, bounded length. Display text is
 * never authority — the server re-sanitizes regardless of client input.
 */
export function sanitizeCoordSessionLabel(label: string | undefined): string {
	if (!label) return 'linq.ts session'
	const cleaned = label
		.replace(/[^\x20-\x7e]/g, ' ')
		.replace(/^[=+\-@|%]+/, '')
		.trim()
		.slice(0, 64)
	return cleaned || 'linq.ts session'
}

/** Advisory status payload written while an operation owns the script lock. */
export interface CoordStatusInfo {
	operationId: string
	sessionLabel: string
	startedAt: number
	/** Diagnostic expiry (startedAt + lock timeout); never consulted for ownership. */
	diagnosticExpiresAt: number
}

/** Render status info as the advisory status-range cells (escaped values). */
export function coordStatusCells(info: CoordStatusInfo): string[] {
	return [
		`linq.ts-coordination:${info.operationId}`,
		sanitizeCoordSessionLabel(info.sessionLabel),
		new Date(info.startedAt).toISOString(),
		new Date(info.diagnosticExpiresAt).toISOString(),
	]
}

/**
 * Browser-capable coordinator client. Owns request identity + durable
 * replay semantics; owns no lock (lock ownership is server-side for the
 * operation lifetime). Credentials live in the injected transport.
 */
export class SheetsCoordinationClient {
	readonly spreadsheetId: string
	constructor(private opts: SheetsCoordinationClientOptions) {
		this.spreadsheetId = opts.spreadsheetId
	}
	private nextId(): string {
		return this.opts.makeRequestId ? this.opts.makeRequestId() : defaultRequestId(this.now())
	}
	private now(): number {
		return this.opts.now ? this.opts.now() : Date.now()
	}
	private async dispatch(request: CoordRequest): Promise<CoordResponse> {
		validateCoordRequest(request)
		if (this.opts.scheduler) {
			const kind = request.operation === 'sheets.receiptQuery' ? 'read' : 'write'
			// Endpoint RPCs are not Google API calls: charge:false keeps them out
			// of the browser Sheets ledger and its cooldowns (the endpoint
			// accounts for its own traffic); deadline/attempt options bound the
			// whole deferral retry policy.
			return this.opts.scheduler.schedule(() => this.dispatchOnce(request), {
				kind,
				operation: request.operation,
				replaySafe: false,
				charge: false,
				deadlineMs: this.opts.deadlineMs,
				maxAttempts: this.opts.maxEndpointAttempts,
			})
		}
		return this.dispatchOnce(request)
	}
	private async dispatchOnce(request: CoordRequest): Promise<CoordResponse> {
		let response: CoordResponse
		try {
			response = await this.opts.transport.call(request)
		} catch (e) {
			throw new SheetsCoordinationError(
				'indeterminate',
				`Coordinator transport failed after dispatch (${redactTransportMessage((e as Error)?.message ?? String(e))}); the operation may have committed. Query the durable receipt before retrying.`,
				{
					requestId: request.requestId,
					spreadsheetId: request.spreadsheetId,
					table: request.tableName,
					operation: request.operation,
				}
			)
		}
		if (response?.version !== 1)
			throw new SheetsCoordinationError('indeterminate', 'Malformed coordinator response.', {
				requestId: request.requestId,
				operation: request.operation,
			})
		if (response.requestId !== request.requestId)
			throw new SheetsCoordinationError(
				'indeterminate',
				'Coordinator response requestId mismatch; treating the outcome as uncertain.',
				{ requestId: request.requestId, operation: request.operation }
			)
		switch (response.outcome) {
			case 'ok':
			case 'receipt':
				return response
			case 'quota-deferred':
				// Definite uncommitted deferral. With a scheduler attached the
				// error carries the clamped hint so the scheduler owner can
				// retry the SAME frozen request within the original deadline;
				// without one it surfaces as a typed retryable failure.
				throw new SheetsCoordinationError(
					'quota-deferred',
					response.message ?? 'Coordinator quota deferred; no mutation was made.',
					{
						requestId: request.requestId,
						spreadsheetId: request.spreadsheetId,
						table: request.tableName,
						operation: request.operation,
					},
					true,
					{
						retryAfterMs:
							typeof response.retryAfterMs === 'number'
								? Math.min(Math.max(0, response.retryAfterMs), this.opts.deadlineMs ?? 120_000)
								: undefined,
						quotaScope: response.quotaScope,
					}
				)
			case 'busy':
				throw new SheetsCoordinationError(
					'busy',
					response.message ?? 'Coordinator lock busy; no mutation was made.',
					{
						requestId: request.requestId,
						spreadsheetId: request.spreadsheetId,
						table: request.tableName,
						operation: request.operation,
					}
				)
			case 'indeterminate':
			case 'reconciliation-required':
				throw new SheetsCoordinationError(
					response.outcome,
					response.message ?? 'Coordinator outcome indeterminate; reconcile before retrying.',
					{
						requestId: request.requestId,
						spreadsheetId: request.spreadsheetId,
						table: request.tableName,
						operation: request.operation,
					}
				)
			default:
				throw new SheetsCoordinationError(
					response.outcome,
					response.message ?? `Coordinator rejected the ${request.operation} operation.`,
					{
						requestId: request.requestId,
						spreadsheetId: request.spreadsheetId,
						table: request.tableName,
						operation: request.operation,
					},
					response.retryable === true
				)
		}
	}
	/** Execute one coordinated write operation under the server lock. */
	async executeWrite(input: {
		tableName: string
		keys?: string[]
		command: CoordWriteCommand
		requestId?: string
	}): Promise<CoordResponse> {
		return this.dispatch({
			version: 1,
			requestId: input.requestId ?? this.nextId(),
			operation: 'sheets.write',
			spreadsheetId: this.spreadsheetId,
			tableName: input.tableName,
			keys: input.keys,
			command: validateCoordCommand(input.command),
			sessionLabel: sanitizeCoordSessionLabel(this.opts.sessionLabel),
		})
	}
	/** Run metadata preparation under the server lock. */
	async prepareTable(input: {
		tableName: string
		keys: string[]
		requestId?: string
	}): Promise<CoordResponse> {
		return this.dispatch({
			version: 1,
			requestId: input.requestId ?? this.nextId(),
			operation: 'sheets.prepareTable',
			spreadsheetId: this.spreadsheetId,
			tableName: input.tableName,
			keys: input.keys,
			sessionLabel: sanitizeCoordSessionLabel(this.opts.sessionLabel),
		})
	}
	/**
	 * Execute a trusted atomic batch. The client carries NO raw cell writes:
	 * registered deployment-side handlers contribute cells/metadata/receipt
	 * changes for the allowlisted table (see coordination-server). Raw
	 * cell payloads are rejected as unauthorized before dispatch.
	 */
	async executeAtomicBatch(input: {
		tableName: string
		/** Registered trusted-handler name; omit to run all registered handlers. */
		handler?: string
		requestId?: string
	}): Promise<CoordResponse> {
		return this.dispatch({
			version: 1,
			requestId: input.requestId ?? this.nextId(),
			operation: 'sheets.atomicBatch',
			spreadsheetId: this.spreadsheetId,
			tableName: input.tableName,
			batch: {
				cells: [],
				...(input.handler ? { handler: input.handler } : {}),
			} as CoordAtomicBatch,
			sessionLabel: sanitizeCoordSessionLabel(this.opts.sessionLabel),
		})
	}
	/** Query the durable receipt for a possibly-committed requestId WITHOUT redispatching. */
	async queryReceipt(requestId: string, receiptFingerprint?: string): Promise<CoordReceipt | null> {
		const response = await this.dispatch({
			version: 1,
			requestId,
			operation: 'sheets.receiptQuery',
			...(receiptFingerprint === undefined ? {} : { receiptFingerprint }),
			spreadsheetId: this.spreadsheetId,
			sessionLabel: sanitizeCoordSessionLabel(this.opts.sessionLabel),
		})
		return response.receipt ?? null
	}
	/**
	 * Durable recovery is lookup-only. A missing receipt can also mean that
	 * maintenance reclaimed it, so it cannot authorize redispatch.
	 */
	durableExecutor(input: { requestId: string; operationKind?: string }) {
		return {
			operationKind: input.operationKind ?? 'sheets.coordinated',
			replaySafe: false,
			resolveAuth: () => null,
			dispatch: (payload: CoordRequest) => this.dispatch(validateCoordRequest(payload)),
			queryOutcome: async (envelope: {
				requestId: string
				payloadJson?: string
			}): Promise<CoordResponse | null> => {
				let payload: CoordRequest
				try {
					payload = validateCoordRequest(JSON.parse(envelope.payloadJson ?? 'null'))
				} catch {
					throw new DurableOutcomeExpiredError('Missing or invalid journaled coordinator payload.')
				}
				if (
					payload.requestId !== envelope.requestId ||
					payload.spreadsheetId !== this.spreadsheetId
				)
					throw new DurableOutcomeExpiredError(
						'Journaled coordinator identity or spreadsheet mismatch.'
					)
				const fingerprint = coordRequestFingerprint(payload)
				let receipt: CoordReceipt | null
				try {
					receipt = await this.queryReceipt(envelope.requestId, fingerprint)
				} catch (e) {
					// Server-side terminal verdicts (expired / scope / identity
					// rejection) arrive as reconciliation-required outcomes —
					// surface them as terminal expiry, never as temporary
					// uncertainty or a verified acknowledgement.
					if (e instanceof SheetsCoordinationError && e.outcome === 'reconciliation-required')
						throw new DurableOutcomeExpiredError(e.message)
					throw e
				}
				if (!receipt) return null
				// Request-bound validation (2.2): the receipt must belong to
				// THIS submission — same identity, payload fingerprint and
				// authenticated scope, and unexpired server-side. A receipt
				// for different bytes/scope is never acknowledged; an
				// expired/unverifiable one is terminal (reconciliation), not
				// temporary uncertainty.
				if (receipt.requestId !== envelope.requestId)
					throw new DurableOutcomeExpiredError(
						`coordinator receipt identity mismatch (receipt '${receipt.requestId}' vs submission '${envelope.requestId}'); explicit reconciliation required.`
					)
				if (receipt.spreadsheetId !== undefined && receipt.spreadsheetId !== this.spreadsheetId)
					throw new DurableOutcomeExpiredError(
						`coordinator receipt scope mismatch (spreadsheet '${receipt.spreadsheetId}' vs '${this.spreadsheetId}'); explicit reconciliation required.`
					)
				if (receipt.expiresAt > 0 && receipt.expiresAt <= this.now())
					throw new DurableOutcomeExpiredError(
						`coordinator receipt for '${envelope.requestId}' expired; explicit reconciliation required.`
					)
				if (receipt.fingerprint !== fingerprint)
					throw new DurableOutcomeExpiredError(
						`coordinator receipt fingerprint mismatch for '${envelope.requestId}'; explicit reconciliation required.`
					)
				if (receipt.outcome !== 'ok') return null
				return {
					version: 1,
					requestId: receipt.requestId,
					outcome: 'ok',
					affected: receipt.affected,
					rows: receipt.rows,
					prepared: receipt.prepared,
					skipped: receipt.skipped,
					reconciled: receipt.reconciled,
				}
			},
		}
	}
	/**
	 * Build a frozen durable envelope for a coordinated request payload.
	 * Envelope/payload identity is verified BEFORE journaling (2.2): a
	 * payload addressed to a different request (or spreadsheet) can never
	 * be journaled under this submission's identity.
	 */
	prepareDurableEnvelope(requestId: string, payload: CoordRequest) {
		const validated = validateCoordRequest(payload)
		if (validated.requestId !== requestId)
			throw new SheetsCoordinationError(
				'indeterminate',
				`durable envelope requestId '${requestId}' does not match payload requestId '${validated.requestId}'; refusing to journal a mismatched submission.`,
				{ requestId, spreadsheetId: this.spreadsheetId, operation: validated.operation }
			)
		if (validated.spreadsheetId !== this.spreadsheetId)
			throw new SheetsCoordinationError(
				'indeterminate',
				`durable envelope scope mismatch: payload spreadsheet '${validated.spreadsheetId}' vs client '${this.spreadsheetId}'; refusing to journal.`,
				{ requestId, spreadsheetId: this.spreadsheetId, operation: validated.operation }
			)
		return createDurableBatchEnvelope({
			requestId,
			operationKind: 'sheets.coordinated',
			scope: { endpoint: 'sheets-coordination', storeId: this.spreadsheetId },
			payload: validated,
		})
	}
}
