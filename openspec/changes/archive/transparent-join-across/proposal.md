# Proposal

## Why

The `manage-cross-source-joins` change made cross-source joins explicit-only: direct `.join()` across execution contexts rejects, and `joinAcross()` carries the full `JoinAcrossOptions` surface. Library users who never join across sources still pay for the join-across machinery in their bundle, and users who do must migrate every call site to a separate API. The mem-cud precedent (`import '@linq.ts/core/mem-cud'` patching prototypes behind a separate entry, default bundle clean) shows the way: join-across should be tree-shaken out by default, patched in on import, with policy layered global → store → per-join.

## What Changes

- Add a tree-shakeable join-across entry: default bundle keeps a minimal cross-context stub in `join()` that throws "no join-across configured"; importing the join-across module patches the resolver seam with the real runner (idempotent, `installSyncMemCud` precedent).
- Add global policy via `configureJoinAcross()` (strategy default `auto`, `allowTransfer` default off, default limits, global `onMetrics` sink). Importing the entry is what makes the function available; calling it sets policy.
- Add per-store policy slot on `AStore` (transfer permission, limits, strategy pin), inherited by transactions and consulted between global defaults and per-join overrides.
- Add an optional trailing `crossSource?: JoinAcrossRequest` parameter to `join()` (backward-compatible; `mode` stays positional). Request-only fields (`mode`, `match`, known/estimated sizes) live only on this per-join box — the compiler rejects them at global/store scope via separate `JoinAcrossPolicy` vs `JoinAcrossRequest` types.
- Reverse the "BREAKING reject" decision from `manage-cross-source-joins`: transparent `join()` dispatches cross-context pairs to the resolver (smallest-side download by default within limits, pushdown only with opt-in) instead of rejecting. The error remains only when no resolver is installed or no strategy is viable within budget.
- Defer strategy selection to terminal time (lazy `Queryable`), since two unknown-size remotes need caller-supplied sizes or a bounded first read that cannot happen at composition time.

## Capabilities

### New Capabilities

- `query-join-across-policy`: layered cross-source join policy (global defaults, per-store overrides, per-join requests) and the tree-shakeable resolver seam that patches the real runner in on import.

### Modified Capabilities

- `query-joins`: transparent cross-context dispatch — direct `join()` across execution contexts resolves via the join-across runner when installed instead of rejecting; same-context native path unchanged.
- `provider-knex`: Knex pushdown hooks (`__joinPushdownKind`, `__fetchByScalarKeys`) move behind the join-across entry so the default provider bundle carries no pushdown machinery.

## Impact

Affects the core `join()` signature (additive optional parameter), `AStore` (new policy slot), `QueryableShape`/`AQueryTable` declarations, the Knex provider (pushdown behind entry point), and bundle-size fixtures (default bundle must not contain join-across markers — new fixture test like the CUD markers). Depends on `manage-cross-source-joins` landing first (the runner being patched in is its `joinAcrossDetailed`).
