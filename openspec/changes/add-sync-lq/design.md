# Design

## Context

`lq` desugars templates to existing method calls (`desugar.ts`, 3600+ lines): grammar/analysis shared (`parser.ts`, `analyzeWriteStructure`), fragment inlining (`inlinePlaceholders`), lambda building (`makeLambda` + `parse*` validators), write binding (`resolveLqWriteBinding`), and deferred `buildWriteSource` with `async runCount/runRows`. Only two points are effect-ful: source materialization (`await toArray()` in `toMergeSource`/`readLqInsertSource`) and executor dispatch (`binding.execute*` promises). The read path chains provider methods generically.

## Goals / Non-Goals

Goals: generic `DesugarPlan<Output, Async>` / `LqResult<Output, Async>`, shared lowering, sync tag + sync constructor + plugin parity. Non-goals: grammar changes, async changes, provider expansion.

## Decisions

### Thread Async, don't fork desugar

Parameterize `DesugarPlan.run()`, `buildWriteSource`, `constructLqWrite`, and `emitWriteCall` on `Async`. All `buildLq*` helpers (match/patch/merge-match/merge-where, key inlining, validation) are pure string/lambda builders — flavor-free, shared unchanged. Only `toMergeSource`/`readLqInsertSource` gain a sync variant (sync `toArray` sniff + `isAsyncQueryable` rejection), and `runCount/runRows` closures call sync vs async binding methods. Rationale: the 3600-line lowering stays single-sourced. Alternative (separate `desugar-sync.ts`) rejected: guaranteed drift.

### Sync entry mirrors async entry

`packages/lq/src/sync.ts` exports `lqSync` with identical `interleave`/`parseLqBody`/`desugar` flow instantiated at `Async=false`; read lowering routes to `SyncQueryable` pipelines when roots are sync and rejects mixed async roots with explicit errors. `plugin.ts` reuses `analyzeWriteStructure` and gains sync `emitWriteCall` sharing placeholder single-evaluation.

## Risks / Trade-offs

- Mixed sync/async composition (sync template over async root) must reject at construction or dispatch — decide once and test both.
- `Await<Async, ...>` in `LqResult` must keep `Awaited<>` ergonomics for async consumers unchanged.

## Migration Plan

Additive, requires `add-sync-cud` (and `add-sync-transaction` for scoped sync writes). Docs-site LQ pages gain sync examples.
