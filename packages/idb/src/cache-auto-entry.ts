// `@linq.ts/idb/cache-auto` — optional automatic synchronization for the
// browser cached store (add-auto-cache-sync). Thin orchestrator only: it
// imports the store surface structurally and never a remote provider,
// server barrel, driver, or query compiler.

export type { AutoSyncHandle, AutoSyncOptions } from './auto-sync'
export { autoSyncBackoffDelay, startAutoSync } from './auto-sync'
export type {
	CacheStatusListener,
	CacheStatusSnapshot,
	CacheStorageEstimate,
} from './cache-store'
