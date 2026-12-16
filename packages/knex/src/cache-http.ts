import type {
	CacheSyncPullRequest,
	CacheSyncPushRequest,
	CacheSyncTransport,
} from '@linq.ts/core/cache-sync'
import {
	CacheSyncResetError,
	validateCacheSyncPullResult,
	validateCacheSyncPushResult,
} from '@linq.ts/core/cache-sync'

export interface CacheHttpRequest {
	method: string
	path?: string
	body?: unknown
	/** Host-supplied auth context; handlers reject when `authorize` returns false. */
	auth?: unknown
	headers?: Record<string, string>
}
export interface CacheHttpResponse {
	status: number
	body: unknown
	headers?: Record<string, string>
}
export interface CacheHttpHandlers {
	handle(req: CacheHttpRequest): Promise<CacheHttpResponse>
	/** Fetch-compatible adapter for hosts with a fetch handler shape. */
	fetch(request: Request): Promise<Response>
}
function errBody(e: unknown): CacheHttpResponse {
	if (e instanceof CacheSyncResetError)
		return { status: 409, body: { error: 'reset-required', code: e.code, message: e.message } }
	const msg = e instanceof Error ? e.message : String(e)
	const status = /rejected by host authorization|not served/.test(msg)
		? 403
		: msg.startsWith('invalid')
			? 400
			: 500
	return { status, body: { error: 'cache-sync-error', message: msg } }
}
/**
 * Framework-neutral handlers over a `CacheSyncTransport` (typically
 * `KnexCacheServer`). Routing/authentication are the host's job: pass an
 * already-authenticated request and (optionally) `authorizeAuth` to re-check.
 */
export function createCacheHttpHandlers(
	transport: CacheSyncTransport,
	options?: {
		authorizeAuth?: (req: CacheHttpRequest) => boolean | Promise<boolean>
		storeId?: string
	}
): CacheHttpHandlers {
	async function handle(req: CacheHttpRequest): Promise<CacheHttpResponse> {
		try {
			if (options?.authorizeAuth && !(await options.authorizeAuth(req)))
				return { status: 401, body: { error: 'unauthorized' } }
			const path = (req.path ?? '').replace(/\/$/, '')
			const method = req.method.toUpperCase()
			const body = (req.body ?? {}) as Record<string, unknown>
			if (method === 'GET' && (path.endsWith('/describe') || path === '/describe')) {
				const storeId = String(body.storeId ?? options?.storeId ?? path.split('/').pop() ?? '')
				return { status: 200, body: await transport.describe(storeId) }
			}
			if (method === 'POST' && path.endsWith('/pull')) {
				const result = await transport.pull(body as never)
				validateCacheSyncPullResult(result)
				return { status: 200, body: result }
			}
			if (method === 'POST' && path.endsWith('/push')) {
				const result = await transport.push(body as never)
				validateCacheSyncPushResult(result)
				return { status: 200, body: result }
			}
			return {
				status: 404,
				body: { error: 'not-found', message: `no cache-sync route for ${method} ${req.path}` },
			}
		} catch (e) {
			return errBody(e)
		}
	}
	return {
		handle,
		async fetch(request: Request): Promise<Response> {
			let body: unknown
			const text = await request.text().catch(() => '')
			if (text) {
				try {
					body = JSON.parse(text)
				} catch {
					body = undefined
				}
			}
			const url = new URL(request.url)
			const storeId = url.searchParams.get('storeId') ?? undefined
			const res = await handle({
				method: request.method,
				path: url.pathname,
				body: body ?? (storeId ? { storeId } : undefined),
				headers: Object.fromEntries(request.headers.entries()),
			})
			return new Response(JSON.stringify(res.body), {
				status: res.status,
				headers: { 'content-type': 'application/json', ...(res.headers ?? {}) },
			})
		},
	}
}
export async function handleCacheHttpRequest(
	transport: CacheSyncTransport,
	req: CacheHttpRequest
): Promise<CacheHttpResponse> {
	return createCacheHttpHandlers(transport).handle(req)
}
/** Injected-fetch client transport (browser or Node fetch). */
export function createFetchCacheTransport(
	baseUrl: string,
	init?: { fetch?: typeof fetch; headers?: Record<string, string> }
): CacheSyncTransport {
	const doFetch = init?.fetch ?? globalThis.fetch
	if (typeof doFetch !== 'function')
		throw new Error('cache-sync fetch client requires a fetch implementation.')
	const base = baseUrl.replace(/\/$/, '')
	const call = async (path: string, payload: unknown): Promise<unknown> => {
		const res = await doFetch(`${base}${path}`, {
			method: path === '/describe' ? 'GET' : 'POST',
			headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
			body: path === '/describe' ? undefined : JSON.stringify(payload),
		})
		const text = await res.text()
		let parsed: unknown
		try {
			parsed = text ? JSON.parse(text) : undefined
		} catch {
			parsed = text
		}
		if (!res.ok) {
			const msg = (parsed as { message?: string })?.message ?? `cache-sync HTTP ${res.status}`
			const code = (parsed as { code?: string })?.code
			if (code === 'CACHE_SYNC_RESET' || (parsed as { error?: string })?.error === 'reset-required')
				throw new CacheSyncResetError(msg)
			throw new Error(msg)
		}
		return parsed
	}
	return {
		async describe(storeId: string) {
			return (await call(`/describe?storeId=${encodeURIComponent(storeId)}`, undefined)) as never
		},
		async pull(req: CacheSyncPullRequest) {
			const r = await call('/pull', req)
			validateCacheSyncPullResult(r)
			return r
		},
		async push(req: CacheSyncPushRequest) {
			const r = await call('/push', req)
			validateCacheSyncPushResult(r)
			return r
		},
	}
}
