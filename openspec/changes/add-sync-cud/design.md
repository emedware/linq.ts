# Design

## Context

Read already dual-flavors via `QueryShape<Entry, Async extends boolean, Self>` (`query.ts`): `Await<Async,T>` and `SameFlavor<Async,T>` select promise vs plain. CUD is async-only: `AExecutor.execute()->Promise`, table verbs `->Promise`, `WriteExecutor{runCount/runRows:Promise}`, `WriteOnlyQuerySource implements QuerySource` with promise-sharing state machine, `runArrayDirect/runSetDirect` sync except `materializeMergeSource` awaiting `toArray()`. `sync.ts` exposes only `DirectQuerySource`.

## Goals / Non-Goals

Goals: one generic CUD path parameterized by `Async`; sync tables, sync executors, sync write-only sources in `core/sync`; identical matching/cardinality/snapshot semantics. Non-goals: transactions (next change), LQ (third change), non-memory providers, plugin emission.

## Decisions

### Generic executor over parallel Sync* classes

Prefer `AExecutor<Handle, Async extends boolean>` with `Await<Async, number>` / `Await<Async, readonly T[]>` returns, `WriteTarget<Entry, Handle, Async>`, `ATable<Entry, Handle, Async>`, `WriteExecutor<Entry, Async>`, and a `WriteOnlyShape<Entry, Async>` implemented by async `WriteOnlyQuerySource` and a new sync source. Rationale: single signature surface mirrors `QueryShape`; call sites that only use async infer `Async=true` and compile unchanged. Alternative (parallel `SyncExecutor/SyncTable/...` hierarchy) rejected: doubles every verb signature and drifts. If inference proves noisy, fall back to `Sync*` type aliases over `Async=false` instantiations — aliases, never copied logic.

### Flavor-free helpers, effect-ful edge

`matchesPartial/toArrayPredicate`, `definedPatch/resolvePatch`, `cloneRow/cloneSnapshot`, `planMerge/planDeleteFrom`, `runArrayDirect/runSetDirect`, `assertWriteAllowed/assertSingle`, and the count/rows mode state machine stay generic and synchronous already (or are made so). Only two points branch on `Async`: `materializeMergeSource` (`await toArray()` vs sync `toArray()` + `isAsyncSource` rejection) and the write-only dispatch cache (`Promise` join vs direct value join). `writeOptions()` gains a sync overload but shares `normalizeWriteOptions` and the `PendingWriteOptions` box.

### sync.ts writable overload

`from<Entry extends object>(source: MemHandle<Entry>): SyncMemTable` (sync verbs, `SyncQuerySource` reads); `from<Entry>(source: IterableRoot<Entry>): SyncQuerySource<Entry>` unchanged. Sync table reuses `MemTable` query delegation via `DirectQuerySource` and dispatches writes through the `Async=false` store.

## Risks / Trade-offs

- Generic `ATable` may ripple into knex/idb/sheets signatures — mitigate with default `Async=true` so existing subclasses compile untouched.
- Sync `mergeFrom` with an async source must reject before mutation — same preflight order as async (`assertReadableSource` + capability check first).
- `count()` predicate on sync write-only sources rejects like async — no filtering on writes.

## Migration Plan

Additive only. Async call sites unchanged. New `core/sync` exports; docs-site core pages gain a sync-writes section.
