# Tasks

## Durable execution prerequisite

- [x] 0.2 Integrate [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md) after add-durable-client-batches. On startup and leader takeover, recover an existing durable submission before starting a new sync. Retain its exact request ID, payload, and cursor across backoff. Stop automatic execution on replay expiry or reconciliation-required status, and never resolve user conflicts automatically. Verify closed-browser recovery, concurrent duplicate dispatch, incompatible ID reuse, receipt expiry, and atomic acknowledgement where applicable. Update docs-site and retain explicit recovery-required outcomes.

## 0. Entry-point separation

- [x] 0.1 Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md) and the design import-boundary mapping. Implement this change’s canonical entries, and verify packed ESM/CJS/types, root-versus-sync isolation, browser dependency graphs, and client-only usage without remote provider instances. Update apps/docs-site and README import examples.

## 1. Observable status and partition reset

- [x] 1.1 Add status snapshot type plus `getStatus(part?)`/`subscribeStatus(listener)` on `BrowserCachedStore`, notified (coalesced, listener-isolated) from applyCommand, pull/push/resolve completion, `setPOV`, and reset. Verify with tests in `packages/idb/tests/cache-store.test.ts` style covering pendingCount after write, conflict-pending lifecycle, unsubscribe, and reload-derived status.
- [x] 1.2 Add `resetPartition(part?)` (single shared native transaction over rows/pending/stage/meta for one partition, clears RAM candidate, notifies status) and `storageEstimate()` (wraps `navigator.storage.estimate` when present, rejects explicitly otherwise). Verify with tests: reset purges only the target partition, pull bootstraps after reset, estimator rejects when unavailable (fake coordination/global stubs).

## 2. Auto-sync orchestrator

- [x] 2.1 Implement `startAutoSync(store, options)` in new `packages/idb/src/auto-sync.ts` with trigger wiring (`online`/`offline`/`visibilitychange` when globals exist, optional interval, optional write-debounce via status subscription, optional `subscribeInvalidations`), pause-while-hidden/offline, and idempotent start plus stop/dispose removing listeners/timers (unrefed where supported). Verify with fake-coordination tests: startup/reconnect/visible triggers sync, hidden/offline pauses, stop prevents further runs, double-start creates no duplicates.
- [x] 2.2 Implement single-flight coalescing (in-flight promise + dirty flag, at most one follow-up) and leader-only execution via `CacheCoordination` (documented degradation without Web Locks). Verify with tests: trigger during in-flight sync does not overlap manual `sync()`, non-leader tab stays idle, leader crash/close allows takeover by surviving tab.
- [x] 2.3 Implement exponential backoff with cap and jitter (injectable clock/random) resetting on success, plus conflict/reset barriers driven by outcome/status (no implicit resolution, no reset tight-loop). Verify with tests: repeated failures back off and pending stays durable, success resets delay, conflicted outcome blocks auto-push until explicit `resolve()` clears it, reset-required surfaces via status.
- [x] 2.4 Bind auto-sync to active partition/POV (capture partition at trigger, re-check before run, retarget on `setPOV`). Verify with test: POV switch mid-sync updates only the originating partition and later triggers target the new partition.

## 3. Entries, fixtures, and docs

- [x] 3.1 Export auto-sync factory/options from a dedicated cache-auto entry (`@linq.ts/idb/cache-auto`) and keep store status types in `@linq.ts/idb/cache`; verify ESM/CJS/types build (`pnpm build` for idb) and packed import isolation (`pnpm check:publish` or existing packed checks).
- [x] 3.2 Extend `fixtures/idb-browser` two-tab scenario with leader failover and online/offline flapping against the in-page transport; verify via `pnpm check:browser` / fixture refresh in native Chromium.
- [x] 3.3 Update `apps/docs-site` `/idb/cache` page (auto-sync lifecycle, status/reset APIs, conflict policy, leader/backoff notes) plus snippet/example, nav entry, and `search.ts` keywords in sync. Verify with `pnpm check:docs` and docs-site tests/build.

## 4. Final integration verification

- [x] 4.1 Run `pnpm build`, `pnpm typecheck`, `pnpm test` (or focused idb suites plus full suite), non-mutating `npx biome check .`, and `pnpm check`; verify every new spec scenario and existing manual-sync regressions, recording environment-dependent checks (live PG untouched; browser fixture per 3.2).
- [x] 4.2 Run `openspec validate add-auto-cache-sync --strict`; reconcile artifacts with implementation before marking tasks complete.

## Workflow follow-up

- Add MongoDB cache server adapter in a later change (pull-only vs writable-provider + replica-set capability decision required).
- Add MySQL/MariaDB Knex cache dialect in a later change if prioritized.
- Archive the change after the project's review requirements are satisfied.

## Entry-point conformance (add-provider-entrypoint-separation)

- [x] Verify against the landed shared layout: `@linq.ts/core/cache-sync` (protocol), `@linq.ts/core/cache-http` (browser fetch client), `@linq.ts/core/cache-http-server` (server handlers); provider `cache` = browser client where applicable, `cache-server` = server/setup — no mixed barrels, packed boundary checks per the shared change.
