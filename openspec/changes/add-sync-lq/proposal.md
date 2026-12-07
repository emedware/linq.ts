# Proposal

## Why

`lq` is async-only: `LqResult<Output> = QuerySource | WriteOnlyQuerySource` (`packages/lq/src/index.ts:67`) and `buildWriteSource` uses `async runCount/runRows` (`packages/lq/src/desugar.ts:1252`). Sync-only consumers using `core/sync` get no LQ comprehension syntax for reads or CUD. This change adds a sync LQ flavor that desugars to the same method calls and dispatches through the sync CUD path from `add-sync-cud` — no duplicated parser/desugar/write-binding logic.

## What Changes

- Generalize `DesugarPlan/LqResult/buildWriteSource/constructLqWrite` over `Async extends boolean`: `DesugarPlan<Output,Async>` (`run(): Await<Async,...>`), `LqResult<Output,Async>`; write lowering (`buildLqWriteMatch/Patch/MergeMatch/MergeWhere/readLqInsertSource`) stays shared — only the source-materialization edge (`toArray` vs `await toArray`) and executor calls (`execute` vs `executeReturning` sync variants) differ by flavor.
- Sync source materialization: sync `toMergeSource/readLqInsertSource` reading `SyncQuerySource.toArray()` or iterables, rejecting async `QuerySource` before mutation with the same diagnostics.
- New sync entry (e.g. `packages/lq/src/sync.ts` + `lqSync` tag) returning the sync instantiation; sync `constructLqWriteSync` for `plugin.ts emitWriteCall` parity; structural analysis (`analyzeWriteStructure/validateWriteTemplate`) shared unchanged.
- Read lowering routes to the `SyncQuerySource` pipeline when roots are sync.

## Capabilities

### New Capabilities

- `sync-lq`: Sync LQ tag + shared-constructor lowering over the generic `Async` parameter.

### Modified Capabilities

(none — async LQ lowering is unchanged; sync is purely additive)

## Impact

`packages/lq/src/{index,sync,desugar,plugin,parser}.ts` (parser shared, not forked), `packages/lq/README.md`, docs-site LQ pages, sync LQ tests. Requires `add-sync-cud` (and `add-sync-transaction` for scoped sync writes). Out of scope: async changes, Knex/IDB/sheets, grammar changes.

## Anti-duplication constraint

Reviewers MUST reject any forked parser, forked `buildLq*` helpers, or duplicated `desugar.ts` write path. The grammar, structural analysis, fragment inlining, and lambda building are flavor-free; `Async` selects only effects (sync vs `await`) at the materialization/dispatch edge.
