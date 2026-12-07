# Proposal

## Why

Read has a sync flavor (`SyncQuerySource` via `packages/core/src/sync.ts:16`), but CUD is async-only (`AExecutor.execute()->Promise`, `WriteOnlyQuerySource`, table verbs `->Promise`). Sync-only consumers (scripts, tests, embedded flows that never `await`) cannot do inserts/updates/deletes without going async. This change adds sync CUD in-memory à la `SyncQuerySource`: `packages/core/src/sync.ts` provides the R/W version while sharing all matching/clone/guard logic through generics — no duplicated runners.

## What Changes

- Generalize CUD execution over `Async extends boolean` (same axis as `QueryShape` in `packages/core/src/query.ts:332`): `AExecutor/WriteTarget/ATable/AStore`, `WriteExecutor`, `WriteOnlyQuerySource`, `writeOptions()` gain a sync (`false`) instantiation returning plain `number`/`readonly Entry[]` instead of `Promise`.
- Reuse existing logic, don't duplicate: single generic path for `assertWriteAllowed`, `toArrayPredicate/matchesPartial`, `definedPatch/resolvePatch`, `cloneRow/cloneSnapshot`, `planMerge/planDeleteFrom`, `runArrayDirect/runSetDirect`, plus count/rows mode state machine from `write-only.ts`.
- Extend `packages/core/src/sync.ts`: writable `from()` overload — `MemHandle (Entry[]|Set<Entry>)` yields a sync table, other iterables stay read-only `SyncQuerySource`. Sync terminals: `count()/toArray()` return values directly.
- Sync-only materialization of source-driven `mergeFrom/deleteFrom` (sync `toArray`, reject async sources before mutation).

## Capabilities

### New Capabilities

- `sync-cud`: Sync CUD write commands and sync write-only sources over the generic `Async` parameter, exposed via `core/sync`.

### Modified Capabilities

(none — async contracts are unchanged; sync is purely additive)

## Impact

`packages/core/src/{cud,table,store,write-only,mem,sync}.ts`, `packages/core/src/sync.ts` public R/W surface, `packages/core/README.md`, docs-site core pages, parity tests (`mem-crud`, `write-only`). Out of scope: transactions (`add-sync-transaction`), LQ (`add-sync-lq`), Knex/IDB/sheets (mem-only).

## Anti-duplication constraint

Reviewers MUST reject any `Sync*` copy of matching/patch/clone/plan/merge/guard code. Sync is a generic `Async=false` instantiation of the existing path; shared helpers stay flavor-free and only effects (`await` vs direct) differ at the terminal edge.
