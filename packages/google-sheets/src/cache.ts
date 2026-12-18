// `@linq.ts/google-sheets/cache` — browser push/pull transport for the
// Sheets cache adapter (add-sheets-cache-adapter).
//
// The browser talks to the deployed cache endpoint through an injected
// authenticated transport (`SheetsCacheTransportSeam.call`); credentials
// never appear here. This entry imports only the shared cache-sync
// contracts/helpers — no provider store, no query compiler, no Apps Script
// globals, no server setup — so `BrowserCachedStore` can push/pull against
// a spreadsheet without loading any remote LINQ implementation.
//
// Endpoint contract: the host wires `SheetsCacheServer` (see
// `@linq.ts/google-sheets/cache-server`) behind `createSheetsCacheRpcHandler`
// (or any equivalent fixed-operation dispatcher). Responses are the fixed
// RPC envelope below; reset-required surfaces as `CacheSyncResetError`,
// indeterminate outcomes throw (the browser journal treats them as
// uncertain and never blindly retries).

import type {
	CacheSyncPullRequest,
	CacheSyncPushRequest,
	CacheSyncTransport,
} from '@linq.ts/core/cache-sync'
import {
	CacheSyncProtocolError,
	CacheSyncResetError,
	validateCacheSyncPullResult,
	validateCacheSyncPushResult,
} from '@linq.ts/core/cache-sync'

/** Transport failure carrying the endpoint's retry classification. */
export class SheetsCacheTransportError extends Error {
	override name = 'SheetsCacheTransportError'
	/** Bounded server quota-deferral hint (definite pre-mutation), when present. */
	readonly retryAfterMs?: number
	constructor(
		message: string,
		readonly retryable: boolean,
		readonly indeterminate: boolean,
		extra?: { retryAfterMs?: number }
	) {
		super(message)
		this.retryAfterMs = extra?.retryAfterMs
	}
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return v != null && typeof v === 'object' && !Array.isArray(v)
}

/** Minimal describe-result shape check (store/schema/auth generations present). */
export function validateSheetsCacheDescribeResult(v: unknown): asserts v is {
	storeId: string
	schemaGeneration: string
	authGeneration: string
	cacheable: boolean
} {
	if (
		!isRecord(v) ||
		typeof v.storeId !== 'string' ||
		!v.storeId ||
		typeof v.schemaGeneration !== 'string' ||
		!v.schemaGeneration ||
		typeof v.authGeneration !== 'string' ||
		typeof v.cacheable !== 'boolean'
	)
		throw new CacheSyncProtocolError('invalid Sheets cache describe result.')
}

/** Fixed cache RPC operations a browser may invoke. No arbitrary requests. */
export type SheetsCacheRpcOperation = 'describe' | 'pull' | 'push' | 'maintain'

/** Wire request envelope for the Sheets cache endpoint. */
export interface SheetsCacheRpcRequest {
	version: 1
	requestId: string
	operation: SheetsCacheRpcOperation
	storeId: string
	/** Operation payload (`CacheSyncPullRequest` / `CacheSyncPushRequest` / maintain options). */
	payload?: unknown
}

/** Wire response envelope for the Sheets cache endpoint. */
export interface SheetsCacheRpcResponse {
	version: 1
	requestId: string
	outcome: 'ok' | 'reset-required' | 'error'
	result?: unknown
	message?: string
	/** True when the failure is safe to retry (quota/backoff, lock busy). */
	retryable?: boolean
	/** True when a committed outcome cannot be ruled out; do not blindly retry. */
	indeterminate?: boolean
	/** Bounded quota deferral hint (definite pre-mutation). */
	retryAfterMs?: number
	/** Quota scope that deferred. */
	quotaScope?: string
}

/** Injected authenticated transport to the deployed cache endpoint. */
export interface SheetsCacheTransportSeam {
	call(request: SheetsCacheRpcRequest): Promise<SheetsCacheRpcResponse>
}

/** Options for {@link createSheetsCacheTransport}. */
export interface SheetsCacheTransportOptions {
	transport: SheetsCacheTransportSeam
	makeRequestId?: () => string
	now?: () => number
	/** Optional endpoint-level scheduler: bounded server deferrals retry the
	 * SAME frozen request (same durable batch ID/payload) under one deadline.
	 * Acknowledged cursor and pending edits are untouched during deferral. */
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
	/** Clamp for server deferral hints in ms (default 120000). */
	deadlineMs?: number
}

let cacheSeq = 0
function defaultRequestId(now: number): string {
	cacheSeq = (cacheSeq + 1) % Number.MAX_SAFE_INTEGER
	return `scache-${now.toString(36)}-${cacheSeq.toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Browser cache transport over the Sheets cache endpoint: describe/pull/push
 * with the shared result validators. `reset-required` maps to
 * `CacheSyncResetError` so the browser cache stages a full re-download
 * (preserving pending edits); indeterminate failures throw a plain error
 * (the durable journal records reconciliation-required, never a resend).
 */
export function createSheetsCacheTransport(opts: SheetsCacheTransportOptions): CacheSyncTransport {
	const now = () => (opts.now ? opts.now() : Date.now())
	const nextId = () => (opts.makeRequestId ? opts.makeRequestId() : defaultRequestId(now()))
	async function call(
		operation: SheetsCacheRpcOperation,
		storeId: string,
		payload?: unknown
	): Promise<unknown> {
		// ONE requestId for the whole logical call: scheduled retries resend
		// the identical frozen request (identity + payload preserved).
		const requestId = nextId()
		if (!opts.scheduler) return callOnce(operation, storeId, payload, requestId)
		const kind = operation === 'pull' || operation === 'describe' ? 'read' : 'write'
		// Endpoint RPC calls are NOT Google API calls: charge:false keeps them
		// out of the browser Sheets ledger and its cooldowns; the endpoint
		// accounts for its own Google traffic server-side.
		return opts.scheduler.schedule(() => callOnce(operation, storeId, payload, requestId), {
			kind,
			operation,
			replaySafe:
				operation === 'push' && !!(payload as CacheSyncPushRequest | undefined)?.batchRequestId,
			charge: false,
			deadlineMs: opts.deadlineMs,
		})
	}
	async function callOnce(
		operation: SheetsCacheRpcOperation,
		storeId: string,
		payload?: unknown,
		requestId: string = nextId()
	): Promise<unknown> {
		let response: SheetsCacheRpcResponse
		try {
			response = await opts.transport.call({
				version: 1,
				requestId,
				operation,
				storeId,
				...(payload !== undefined ? { payload } : {}),
			})
		} catch (e) {
			throw new SheetsCacheTransportError(
				`Sheets cache transport failed after dispatch (${(e as Error)?.message ?? String(e)}); the operation may have committed. ` +
					`Retry recognition (creationRequestId / batchRequestId replay) applies on the next attempt.`,
				false,
				true
			)
		}
		if (response?.version !== 1 || response.requestId !== requestId) {
			throw new SheetsCacheTransportError(
				'Sheets cache endpoint returned a malformed or mismatched response; treating the outcome as uncertain.',
				false,
				true
			)
		}
		switch (response.outcome) {
			case 'ok':
				return response.result
			case 'reset-required':
				throw new CacheSyncResetError(
					response.message ?? 'Sheets cache cursor expired; a full re-download is required.'
				)
			default:
				throw new SheetsCacheTransportError(
					response.message ?? `Sheets cache endpoint rejected the ${operation} operation.`,
					response.retryable === true,
					response.indeterminate === true,
					typeof response.retryAfterMs === 'number'
						? {
								retryAfterMs: Math.min(
									Math.max(0, response.retryAfterMs),
									opts.deadlineMs ?? 120_000
								),
							}
						: undefined
				)
		}
	}
	return {
		async describe(storeId: string) {
			const r = await call('describe', storeId)
			validateSheetsCacheDescribeResult(r)
			return r as never
		},
		async pull(req: CacheSyncPullRequest) {
			const r = await call('pull', req.storeId, req)
			validateCacheSyncPullResult(r)
			return r
		},
		async push(req: CacheSyncPushRequest) {
			const r = await call('push', req.storeId, req)
			validateCacheSyncPushResult(r)
			return r
		},
	}
}

/**
 * Callable maintenance over the same endpoint (host-scheduled, fixed
 * operation). Retention windows are configured on the server
 * (`SheetsCacheServer` options / `maintain()` arguments); the RPC payload
 * carried here is intentionally empty.
 */
export async function maintainSheetsCache(
	optsTransport: SheetsCacheTransportSeam,
	storeId: string,
	options?: { makeRequestId?: () => string; retention?: Record<string, number> }
): Promise<{
	retentionEpoch: number
	oldestCursorBoundary: number
}> {
	const requestId = options?.makeRequestId ? options.makeRequestId() : defaultRequestId(Date.now())
	const response = await optsTransport.call({
		version: 1,
		requestId,
		operation: 'maintain',
		storeId,
		payload: options?.retention ?? {},
	})
	if (response?.version !== 1 || response.requestId !== requestId) {
		throw new SheetsCacheTransportError(
			'Sheets cache endpoint returned a malformed or mismatched maintenance response.',
			false,
			true
		)
	}
	if (response.outcome !== 'ok') {
		throw new SheetsCacheTransportError(
			response.message ?? 'Sheets cache maintenance was rejected by the endpoint.',
			response.retryable === true,
			response.indeterminate === true
		)
	}
	return response.result as { retentionEpoch: number; oldestCursorBoundary: number }
}
