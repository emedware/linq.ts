# Proposal

## Why

Proposal A ("translate") gives `where` after `group ... into` an honest chain
position but leaves the aggregate position (`where g.count() > 1`) failing
loudly on `knex`: no provider has a HAVING-level primitive, so there is
nothing to lower to. C# supports this on both LINQ to Objects (filter the
group stream) and EF Core (`HAVING`). To reach parity, the capability itself
must be built: a post-group filter stage on the `Queryable` surface, lowered
natively per provider, which `lq` (runtime + compile) then targets.

## What Changes

- New `Queryable` capability: filter grouped rows post-projection (HAVING
  semantics) on `mem` (native filter over grouped rows), `knex` (SQL `HAVING`
  over the grouped builder in the same single statement), and the sync/IDB
  surfaces that already implement `groupBy` (or explicit reject where the
  surface cannot express it).
- `lq` runtime: `where` after `group ... into` referencing aggregates
  (`g.count()`, mixed key + aggregate) lowers to the new stage instead of
  failing with "need HAVING". Key-only `where` keeps its pushdown (unchanged).
- `lq-compile`: aggregate `where` after `group ... into` emits the same new
  stage (key-only keeps the pre-group pushdown from proposal A). This change
  depends on proposal A conceptually (positional lowering) but can be
  implemented after it; if A is skipped, this change includes the positional
  emission.
- `validate-only` accepts both positions (as today for key-only; newly for
  aggregate).

## Capabilities

### New Capabilities

- `query-having`: post-group row filtering (HAVING semantics) on the
  `Queryable` surface with per-provider lowering.

### Modified Capabilities

- `lq-build-plugin`: compile emission slice gains aggregate `where` after
  `group ... into` with full mem≡knex≡runtime parity (replacing proposal A's
  "knex rejects explicitly" scenario).
- `lq-parity-continuations`: `where` after `group ... into` supports
  aggregates via the new stage (the "project with `select` first" fix hint
  narrows to exotic shapes only).

## Impact

- `packages/core`: new operator on the `Queryable` surface + mem/sync
  lowering; expression-IR support if the predicate needs it.
- `packages/knex`: `HAVING` lowering in `toKnexGroupBy` (or a chained stage
  on the grouped builder) + statement-budget tests (still one statement).
- `packages/lq`: runtime `executeOps` + `analyzeStructure`/`emitMethodCalls`
  target the new stage.
- `packages/idb` + sheets: parity or explicit reject per surface.
- Tests: mem/knex/IDB parity for aggregate `where`; statement budgets;
  docs-site provider + LQ pages.
