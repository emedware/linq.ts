# Design

## Context

See proposal.md Why. `fixtures/lq-sync/src/main.ts` imports `@linq.ts/core/sync`,
but `packages/core/src/sync.ts` re-exports from `mem.ts`, which imports the whole
async stack; `packages/lq/src/emit.ts:constructLqEmitWrite` instantiates the async
`WriteOnlyQueryable`; `desugar.ts:emitMethodCalls` emits bare `from(__base)`.
Rollup therefore retains `AStore/runTransaction/MemTransaction/MemQueryable/...`
(~35–40 KB) plus promise machinery. `DirectQueryable` methods and ~60
`unsupported()` stubs per write-only class cannot tree-shake as class methods.
`mem.ts`/`query.ts` diagnostics dominate strings (81%/68% of those sections).

## Goals / Non-Goals

**Goals:** sync-only import graph; sync emit helper; `__from` read fix; insert path
without merge/deleteFrom planners; deduped diagnostics; size ratchet in fixture.

**Non-Goals:** grammar/parser changes; async behavior changes; public API renames;
lean-queryable op removal beyond dead-code elimination (stubs collapse but messages stay).

## Decisions

- **New `packages/core/src/mem-sync.ts`** (or `sync-lean.ts`) holding
  `SyncMemStore/SyncMemTable/fromScalar/runDirectSync-insert/update/delete` +
  minimal imports (`cud.AExecutor`, `query` guards, lean queryable) over
  narrowing `mem.ts` in place — `mem.ts` stays the full async+sync entry, the new
  module is the diet entry. Alternative (conditional re-export flags): rejected,
  bundlers cannot split on flags.
- **New `packages/lq/src/emit-sync.ts:constructLqEmitWriteSync`** returning
  `SyncWriteOnlyQueryable` with sync `runCount/runRows`; plugin picks emit helper
  by target flavor. Alternative (parameterize existing helper): rejected, the
  `WriteOnlyQueryable` import alone pins the async class.
- **`emitMethodCalls` emits `__from(__base)`** with the existing guarded import
  injection; plugin injects from `@linq.ts/core/sync` when compiling sync.
- **Split `runDirectSync`**: `runDirectSyncInsert` (no merge imports) + general
  path; fixture's `insert` then drops `planMerge/planDeleteFrom` subgraphs.
- **Diagnostics**: shared `got(value)` + `fail*` helpers, short stable messages
  (keep clause-index/diagnostic parity assertions green); `unsupported` via single
  trap preserving exact messages.
- **Size ratchet**: `scripts/report-sizes.mjs` gains ceilings + `--check`; fixture
  test asserts absence of async markers and ceilings.

## Risks / Trade-offs

- [Risk] Rollup keeps shared modules via `query.ts` utils → Mitigation: audit
  `sync` import closure per task; split `query.ts` if needed.
- [Risk] Shortened messages break diagnostic-parity tests → Mitigation: change
  only sync-emit-exclusive strings first; run lq/core suites per task.
- [Risk] `Proxy` trap breaks `instanceof`/enumeration expectations → Mitigation:
  prefer explicit method list generated once over `Proxy` if tests object; keep
  messages byte-identical.
- [Risk] Flavor detection for emit helper picks wrong helper → Mitigation: default
  to existing helper unless target is provably sync; fallback keeps runtime tag.

## Migration Plan

Additive modules + plugin emission switch; no migration. Rollback: revert plugin
emitter + fixture imports. Verify with `refresh.sh` (rebuild, bundle, sizes, tests).
