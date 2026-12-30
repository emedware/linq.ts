# Design

## Context

QueryableShape.owner identifies a provider shared by many roots. DirectQueryable.spawn can replace the iterable, and CachedQueryable.load rebuilds memory queries from the current partition. BrowserCachedStore.subscribeStatus also reports activity that leaves data unchanged. None alone identifies a changed result.

## Goals / Non-Goals

**Goals**

Keep query execution deferred, preserve sync and async types, and allow push events without requiring new methods on third-party Queryable implementations.

**Non-Goals**

No proxies, polling, automatic cross-tab transport, database change capture setup or per-operator incremental maintenance. Diffs describe net effects between reads. Intermediate writes can cancel out.

## Decisions

### Public contract

Export watch from an optional @linq.ts/core/watch subpath. Return a terminal ObservedQuery with no query operators, write methods or read() alias. Keep the original query composable. Preserve sync and async return types for collection materializers, changed() and keyed changes().

```ts
const active = db.users.where(u => u.active)
const observed = watch(active, { key: u => u.id })
const rows = await observed.toArray()
const delta = await observed.changes()
```

Evaluate the original query once via toArray() per materialization. Stage an isolated snapshot of the full ordered rows before conversion. Reuse existing collection semantics for toArray(), toList(), toHashSet(), toDictionary() and toLookup(), including stableKey set equality, last-wins dictionary keys and lookup ordering. Validate listener keys independently of conversion keys. Commit the staged baseline only after conversion succeeds. This preserves duplicates and ordering for future comparisons even when the returned collection loses information.

 Offer subscribeDirty(callback), subscribe(next, onError) for exact results, invalidate(), coverage and dispose(). Each subscription returns an unsubscribe function. Reject operations after disposal. Attaching a hint callback does no initial work. Exact subscription delivers initial rows even for an empty result.

### Source identity and coverage

Use a lightweight optional symbol for source metadata and a weak registry keyed by underlying collection or cache instance plus table. Keep comparison and subscription code outside normal read bundles. Carry dependencies through table delegates, binds, clones, spawn and async wrappers. Union explicit join and set operands before wrapping them in iterables. Report coverage per dependency (local writes, provider events, host signals or manual), marking opaque inputs incomplete. Require repeatable inputs, reject identifiable iterator roots and document caller responsibility for opaque iterables.

Publish after visible mutation, including partial successes if a batch fails after applying writes. Deduplicate transaction targets at commit. For cached tables publish after durable local edits, pull, reconciliation, reset and replacement. Invalidate all affected views on partition switch. Keep remote hints on the existing auto-sync path until rows are readable.

Provider adapters and the optional host subscribeInvalidations(signal) hook return teardown functions. A provider with native events can forward external commits directly. A reconnect gap signals a refresh. Plain arrays provide local coverage only. No new transport ships here.

### Ordering and acknowledgement

Attach signals before reading. Increment a listener generation immediately per signal, coalesce callbacks per microtask and schedule exact work only for subscribers. Capture generation at read start and acknowledge that generation on success. A boolean reset could erase intervening writes. Serialize asynchronous operations per listener and queue one follow-up evaluation for signals during subscriber work. A failure leaves dirty set, preserves snapshots and reports through rejection or subscriber error callback. Retry on the next signal or explicit operation. Isolate callback errors and ignore queued deliveries after teardown.

Keep the consumer baseline separate from each subscriber's last delivered snapshot. Use existing toArray() for every fresh evaluation. An exact callback never acknowledges a read. No timer runs while idle.

### Comparison

Default to recursive value comparison of acyclic plain records, arrays, dates and primitives, ignoring record property order and preserving sequence order. Copy snapshots before exposing rows. Require custom snapshot and equality functions for unsupported values, otherwise fail explicitly. Recommend deterministic ordering. For keyed listeners validate uniqueness on every snapshot, use Map key equality and emit additions and updates in current order and removals in prior order. A key change removes and adds. Initial empty changes() reports changed false because its comparison starts from an empty sequence.

## Risks / Trade-offs

- Full query evaluation plus linear snapshot storage can be costly. Use hint subscriptions for expensive queries and share one evaluation across concurrent exact subscribers.
- Incomplete events can leave dirty false. Expose coverage and support explicit fresh checks or host signals.
- Optional metadata can increase bundle cost. Check existing import fences and bundle tests. Rollout is additive and removing watch consumers requires no data migration.
