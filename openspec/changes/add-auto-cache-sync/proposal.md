# Proposal

## Why

The browser cached store archived in `add-browser-cached-store` requires applications to call `pull()`, `push()`, and `sync()` manually. Offline-first applications must instead react to reconnection, tab visibility, and local writes without polling by hand — while never auto-resolving conflicts, never running concurrent syncs, and only one tab per partition doing the work.

## What Changes

- Add an optional auto-sync module for `BrowserCachedStore` that runs sync automatically on startup, on reconnection (`online`), and when the tab becomes visible again, with optional debounced push after local writes and optional interval polling.
- Automatic sync is single-flight per partition, leader-only across tabs (reusing the existing Web Locks coordination), paused while hidden/offline, and uses exponential backoff with jitter on failures.
- Automatic sync never resolves conflicts: a conflicted outcome stops auto-push, surfaces the conflict through status, and waits for explicit `resolve()`.
- Add a status/subscription API on the cached store exposing pending count, last-sync outcome/error, conflict-pending, and reset-required state, so applications can render sync UI without manual polling.
- Add an optional invalidation hook input (e.g. SSE/WebSocket/`EventSource`-shaped subscribe function supplied by the host) that triggers a pull; hosts without push invalidation keep interval/startup/reconnect triggers only.
- Add a partition reset/purge operation (`resetPartition` or equivalent) for logout/POV-wipe, and storage-usage reporting where the platform supports it.
- Extend browser fixtures (two-tab leader failover, online/offline flapping, conflict barrier) and docs-site guidance for the auto-sync lifecycle.

Out of scope: new server adapters (MongoDB, MySQL Knex dialect), partial/lazy table caching, encryption at rest, and server-side push protocols beyond the browser hook input.

## Capabilities

### New Capabilities

- `browser-cache-auto-sync`: Automatic pull/push triggers, single-flight and cross-tab leader coordination, backoff, conflict barrier, lifecycle, and optional invalidation hints for the browser cached store.

### Modified Capabilities

- `browser-cached-store`: Add observable sync status (pending count, last outcome, conflict/reset state) and a partition reset operation; automatic sync composes with existing explicit `pull()`/`push()`/`sync()`/`resolve()` without changing their semantics.

## Impact

Optional auto-sync entry in `@linq.ts/idb/cache-auto` with status on `@linq.ts/idb/cache` (auto-sync factory/options and status types on `BrowserCachedStore`), `packages/idb/src/cache-store.ts` and coordination plumbing, `packages/idb/tests/*` coverage, `fixtures/idb-browser` two-tab scenarios, and `apps/docs-site` (`/idb/cache` page, `search.ts`, snippets). No changes to the `store-cache-sync` wire contract or to Knex server adapters; explicit manual sync remains available and unchanged.

## Entry-point conformance

This change SHALL conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md), proposed by add-provider-entrypoint-separation. IDB/cache-auto owns optional automatic synchronization. IDB/cache owns explicit local caching and status. Auto-sync operates through structural lifecycle/status interfaces without importing any remote provider or server barrel.

## Durable execution dependency

Depends on add-durable-client-batches and conforms to [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md). On startup and leader takeover, recover an existing durable submission before starting a new sync. Retain its exact request ID, payload, and cursor across backoff. Stop automatic execution on replay expiry or reconciliation-required status, and never resolve user conflicts automatically.
