# @linq.ts/core changelog

## 0.1.2 (unreleased)

- **Provider migration.** The shared query interface now requires sequence methods. Implement them or call `unsupportedSequence(op, provider)` for unsupported operations. Upgrade providers alongside Core to keep their query types compatible.
- Sync and async memory queries now share `append`, `prepend`, `skipWhile`, `takeWhile`, `skipLast`, `takeLast`, `chunk` and `zip`. Terminals retain the receiver’s sync or async behavior. Remote providers can reject operations without fetching rows.
- Import `watch` from `@linq.ts/core/watch` to subscribe to invalidations, inspect dependency coverage and compare snapshots. With a unique row key, `changes()` reports additions, removals and before/after values for updates.
- Added cache synchronization contracts in `/cache-sync`. Browser fetch clients and server handlers have separate entry points, `/cache-http` and `/cache-http-server`.
- Added `/durable-batches` to validate and serialize versioned requests, register handlers and recover pending submissions. Expired outcomes have a distinct error so callers can reconcile them.
