// `@linq.ts/core/cache-http` — protocol-neutral injected-fetch push/pull
// client (browser or Node fetch). Optional entry: never imported by the
// default bundle, and its graph is only `cache-sync` contracts/helpers —
// no provider, driver, or server handler modules. Pair with any
// `CacheSyncTransport` endpoint (e.g. a Knex/MongoDB server mounted behind
// `createCacheHttpHandlers` from `@linq.ts/core/cache-http-server`) or an
// explicit local cached store (`@linq.ts/idb/cache`).

import type { CacheSyncPullRequest, CacheSyncPushRequest, CacheSyncTransport } from './cache-sync'
import {
	CacheSyncResetError,
	validateCacheSyncPullResult,
	validateCacheSyncPushResult,
} from './cache-sync'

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
			method: path.startsWith('/describe') ? 'GET' : 'POST',
			headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
			body: path.startsWith('/describe') ? undefined : JSON.stringify(payload),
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
