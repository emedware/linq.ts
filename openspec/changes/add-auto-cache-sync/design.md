# Design

## Context

See proposal.md for motivation and specs for acceptance behavior. `BrowserCachedStore` already exposes explicit `pull()`/`push()`/`sync()`/`resolve()`, `pendingChanges(part)`, and cross-tab `CacheCoordination` (`withLock` via Web Locks, `publish` via BroadcastChannel) with messages `cache-sync-lock` / `cache-sync-done` / `cache-pov-switch`. There is no subscribe direction, no status surface, and no automatic triggering. Sync execution is already serialized per partition by the coordination lock, and candidate conflicts live only in RAM, which the conflict barrier relies on.

## Goals / Non-Goals

Provide automatic, coalesced, leader-only sync on top of the existing manual operations without changing wire semantics. Keep all automatic behavior in the idb package; no core contract or Knex server changes.

**Non-Goals:** server push protocols (SSE/WS endpoints are host-supplied only), new server adapters, partial caching, background execution after tab close (no service worker scheduling).

## Decisions

### Auto-sync as a thin orchestrator over manual operations

Add `startAutoSync(store, options)` (name proposed) returning `{ stop/dispose, status }`, implemented in a new `auto-sync.ts` in the `@linq.ts/idb/cache-auto` entry. It calls the store's existing `sync()` — never transport directly — so lock, generation, candidate, and POV rules are inherited unchanged. Alternative (auto logic inside `BrowserCachedStore`): rejected; manual-only stores stay minimal and existing tests/behaviour are untouched by default.

### Single-flight via coalescing flags, leader via coordination lock

The orchestrator keeps an in-flight promise per partition plus a `dirty` flag: triggers during a run set `dirty` and schedule exactly one follow-up. Leader election reuses the existing lock key: only the tab that can acquire/hold leadership runs triggers; leadership is re-checked cheaply before each run (e.g. attempt lock acquisition with a short/no wait through an extended `CacheCoordination`, or a heartbeat + `cache-sync-done` timestamp). Fallback coordination (no Web Locks) degrades to in-process single-flight plus BroadcastChannel timestamps — documented as best-effort in Node/test environments. Exact mechanism is an implementation task decision, constrained by the spec scenarios (non-leader idle, crash takeover).

### Triggers and pause conditions

Subscribe (when present on `globalThis`): `online`, `offline`, `visibilitychange`, plus optional interval timer and debounce timer after local writes (hooked via the new status subscription, not by intercepting writes). Hidden or offline pauses scheduling; becoming visible/online fires an immediate coalesced sync. All listeners/timers are removed on stop/dispose; timers are `unref`ed where supported so Node tests do not hang. Missing browser globals (Node) simply disable those triggers.

### Backoff in RAM only

Exponential delay `min(cap, base * 2^attempt)` with jitter (injectable `random`/`now` for deterministic tests), reset on success. Failures are reported through status (`lastError`) — no durable cursor/pending mutation, which existing manual-path guarantees already provide.

### Conflict and reset barriers

The orchestrator inspects `sync()`/`pull()` outcomes and status: `conflicted` sets a barrier flag that suppresses push (and repeated pulls that would churn the RAM candidate); clearing is driven by observing status transition after `resolve()` (conflict-pending goes false) rather than wrapping `resolve()`. `reset-required` is surfaced via status; the existing explicit `redownload()`/pull reset path remains caller-driven, so no tight loop is possible.

### Status API on the store

Add `getStatus(part?)` and `subscribeStatus(listener): unsubscribe` to `BrowserCachedStore`, backed by an in-RAM listener set notified from the same places that already mutate pending/meta/candidate today (`applyCommand`, pull/push/resolve completion, `setPOV`, reset). Snapshot shape (proposed): `{ partition, pov, pendingCount, syncing, lastSyncAt, lastOutcome, lastError, conflictPending, resetRequired }`. `pendingCount` is derivable from `pendingChanges()`; conflict-pending derives from the RAM candidate; reset-required is recorded when a pull returns that outcome until a successful sync clears it.

### Invalidation hints (optional input)

Option `subscribeInvalidations?: (signal: () => void) => (() => void) | void` — host wires SSE/WebSocket/`EventSource`/polling residue; module only calls `signal()` → coalesced trigger. No transport/server changes; framework-neutral like `createFetchCacheTransport`.

### Partition reset and storage reporting

`resetPartition(part?)` deletes rows/pending/stage/meta records for exactly one partition inside one shared native transaction (reusing `runSharedIdbTransaction`), clears RAM candidate state for that partition, and notifies status. `storageEstimate()` wraps `navigator.storage.estimate()` when present and rejects explicitly otherwise. Auto-sync handles bound to a reset partition observe empty pending state and bootstrap on next sync.

### POV binding

Triggers capture `store.partition` at fire time and re-check before running; the underlying manual ops already bind in-flight responses to their originating partition, so the orchestrator only needs to avoid launching work for a stale partition and to stop timers keyed to the old partition on `setPOV` (status subscription observes POV).

## Risks / Trade-offs

- Web Locks leadership unavailable (Node, older browsers) → documented degradation to in-process/BroadcastChannel heuristics; manual sync correctness is unaffected.
- Interval polling cost/battery → opt-in, default off; debounce and pause-while-hidden keep defaults quiet.
- Status notifications during high-frequency writes → coalesce notifications per microtask/tick; listener errors are isolated (try/catch per listener).
- Auto-sync in follower tabs could surprise → leader-only by default; spec scenario pins behavior in tests with fake coordination.

## Migration Plan

Additive optional entry only: existing manual `pull/push/sync/resolve` behavior unchanged, no DB schema/version bump (status is derived; reset reuses existing stores). Docs: extend `/idb/cache` with auto-sync lifecycle + status/reset guidance, keep nav/search in sync. Rollback is removing the new exports; no data migration involved.

## Import boundaries

Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md). IDB/cache-auto owns optional automatic synchronization. IDB/cache owns explicit local caching and status. Auto-sync operates through structural lifecycle/status interfaces without importing any remote provider or server barrel.

Verify packed ESM/CJS loading, declaration isolation, and browser module graphs. Browser client entries exclude remote LINQ implementations, query compilers, drivers, and server setup/assets. Driver-backed server entries may use their driver without depending on direct provider classes. Shared low-level transport code remains reusable. The shared separation change owns common boundary tooling and canonical Knex migration. This change owns its concrete entry implementation and checks.

## Durable submission integration

Use [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md) as the recovery contract. On startup and leader takeover, recover an existing durable submission before starting a new sync. Retain its exact request ID, payload, and cursor across backoff. Stop automatic execution on replay expiry or reconciliation-required status, and never resolve user conflicts automatically.

Freeze submitted operations before dispatch and preserve later edits separately. A deliberate revised operation gets a new ID after the earlier outcome is reconciled. Existing no-blind-retry rules continue to apply to unsupported or uncertain operations, while negotiated replay sends the unchanged journaled request. Expired receipts require explicit reconciliation.
