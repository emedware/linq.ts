// `@linq.ts/knex/cache-server` — canonical server entry: SQL tracking
// setup + synchronization server over Knex. Server-only (Node/driver):
// browser push/pull clients import `createFetchCacheTransport` from
// `@linq.ts/core/cache-http` and never load this graph.

export type {
	CacheHttpHandlers,
	CacheHttpRequest,
	CacheHttpResponse,
} from '@linq.ts/core/cache-http-server'
export { createCacheHttpHandlers, handleCacheHttpRequest } from '@linq.ts/core/cache-http-server'
export type { CacheServerOptions } from './cache-server'
export { createKnexCacheServer, KnexCacheServer } from './cache-server'
export type {
	CacheDialect,
	CacheSetupOptions,
	CacheSetupResult,
	EffectiveCacheSchema,
} from './cache-setup'
export {
	CACHE_BATCH_RECEIPT_TABLE,
	CACHE_CLOCK_TABLE,
	CACHE_RECEIPT_TABLE,
	CACHE_STORE_TABLE,
	cacheDialect,
	describeCacheStore,
	inspectCacheSchema,
	metaTable,
	setupCacheTracking,
} from './cache-setup'
