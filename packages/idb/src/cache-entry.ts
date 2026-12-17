// `@linq.ts/idb/cache` — browser cached store (optional entry).

export type {
	CacheConflict,
	CacheCoordination,
	CacheCoordinationMessage,
	CachedStoreOptions,
	CacheStatusListener,
	CacheStatusSnapshot,
	CacheStorageEstimate,
	PullOutcome,
	PushOutcome,
	Resolution,
} from './cache-store'
export {
	BrowserCachedStore,
	CACHE_JOURNAL_STORE,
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
// The browser HTTP client is `createFetchCacheTransport` from
// `@linq.ts/core/cache-http` (injected fetch, no remote provider/driver/graph
// import); this entry accepts any injected `CacheSyncTransport`. Local
// cached-table LINQ execution is the intentional dependency here — remote
// provider implementations are never imported.
