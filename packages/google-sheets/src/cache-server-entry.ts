// `@linq.ts/google-sheets/cache-server` — canonical server entry:
// snapshot-based cache setup, maintenance, and trusted handlers over the
// coordinator authority. Server-only (Apps Script / Node host): browser
// push/pull clients import `createSheetsCacheTransport` from
// `@linq.ts/google-sheets/cache` and never load this graph.

export type {
	CacheHttpHandlers,
	CacheHttpRequest,
	CacheHttpResponse,
} from '@linq.ts/core/cache-http-server'
export { createCacheHttpHandlers, handleCacheHttpRequest } from '@linq.ts/core/cache-http-server'
export type {
	CacheSyncPushAccepted,
	CacheSyncPushRefused,
	CacheSyncPushResult,
	CacheSyncRemoteChange,
	CacheSyncRetentionPolicy,
	CacheSyncStoreDescriptor,
} from '@linq.ts/core/cache-sync'
export type {
	SheetsCacheBatchTransport,
	SheetsCacheMaintainOptions,
	SheetsCacheServerOptions,
	SheetsCacheSetupResult,
	SheetsCacheSheetProvisioner,
	SheetsCacheSheetResolver,
} from './cache-server'
export {
	createSheetsCacheRpcHandler,
	createSheetsCacheServer,
	SHEETS_CACHE_BATCHES_SHEET,
	SHEETS_CACHE_COMPANION_SCHEMAS,
	SHEETS_CACHE_COMPANION_SHEETS,
	SHEETS_CACHE_DEFAULT_RETENTION_MS,
	SHEETS_CACHE_DEFAULT_SNAPSHOT_TTL_MS,
	SHEETS_CACHE_MARKER,
	SHEETS_CACHE_META_SHEET,
	SHEETS_CACHE_OBSERVED_SHEET,
	SHEETS_CACHE_RECEIPTS_SHEET,
	SHEETS_CACHE_ROW_METADATA_KEY,
	SHEETS_CACHE_SNAPSHOTS_SHEET,
	SHEETS_CACHE_TOMBSTONES_SHEET,
	SheetsCacheServer,
	setupSheetsCacheSheets,
} from './cache-server'
export type { SheetsLedgerHost } from './scheduling'
export { AppsScriptSheetsAdmissionStore, tryReserveSheetsAdmission } from './scheduling'
