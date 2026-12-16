// `@linq.ts/knex/cache` — DEPRECATED server-only compatibility alias.
//
// Canonical server entry is `@linq.ts/knex/cache-server`; this alias keeps
// the previously published path working for the current compatibility
// window. It is server-only by design and must never grow client exports:
// browser push/pull clients use `createFetchCacheTransport` from
// `@linq.ts/core/cache-http`. Removal requires a separately approved
// breaking release.

export * from './cache-server-entry'
