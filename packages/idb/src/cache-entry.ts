// `@linq.ts/idb/cache` — browser cached store (optional entry).

export type {
	CacheConflict,
	CacheCoordination,
	CacheCoordinationMessage,
	CachedStoreOptions,
	PullOutcome,
	PushOutcome,
	Resolution,
} from './cache-store'
export {
	BrowserCachedStore,
	CACHE_META_STORE,
	CACHE_PENDING_STORE,
	CACHE_ROWS_STORE,
	CACHE_STAGE_STORE,
	CachedTable,
	cachedDbConfig,
	defaultCoordination,
	partitionOf,
} from './cache-store'
export type { SharedIdbTransaction } from './shared'
export { IdbScopeError, runSharedIdbTransaction } from './shared'
// `createFetchCacheTransport` lives in `@linq.ts/knex/cache` (server entry)
// and is re-exported by the transport example; the browser client accepts any
// injected `CacheSyncTransport`.
