# Design

## Context

See proposal.md (Why). Current state: `Queryable` has no post-group filter —
`groupBy(keySel, resultSel)` fuses grouping + projection, and the grouped
builder on knex (`toKnexGroupBy`, `packages/knex/src/engine.ts:834`) selects
aggregates with no `HAVING` stage after it. Proposal A (sibling change)
gives `where` after `group ... into` a chain position; this change makes the
aggregate position executable everywhere instead of knex-rejected.

## Goals / Non-Goals

**Goals:** HAVING semantics on `mem`, `knex` (single statement), and the
`sync` surface; `lq` runtime + compile target it for aggregate `where` after
`group ... into`; explicit reject only where a surface truly cannot express
it (IDB/sheets if their `groupBy` is client-side — then filter client-side
too, or reject with a named diagnostic).

**Non-Goals:** splitting mixed key+aggregate `where` across pre/post positions
(keep proposal A's classification: mixed → HAVING); `orderby` after `into`;
`join` after `group ... into`.

## Decisions

### New stage on the `Queryable` surface, not an `lq`-only trick

Options: (a) knex-only raw `havingRaw` escape hatch called from `lq`
emission; (b) first-class stage (`having(predicate)` or a `groupBy` overload
carrying the filter) on `core` with per-provider lowering. Take (b): an
escape hatch would be provider-specific emission from provider-blind code —
the exact pattern proposal A avoids. The stage predicate addresses the
*grouped-row* scope (`key` / aggregate aliases); the expression IR
(`DbValue`/`DbObject`) already scopes post-group names, so the compiler work
is mostly reuse.

- **mem/sync:** filter the grouped rows natively after the existing group
  pass (same code path as `.where()` on projected rows, but positioned by
  the provider, not by chaining order).
- **knex:** extend `toKnexGroupBy` (or a chained combinator on the grouped
  builder) to append `HAVING <pred>` compiled from the same IR, in the same
  statement. Aggregates already lower (`lowerGroupAggregate`); the HAVING
  predicate reuses them. Statement budgets stay at 1.
- **Alternative (subquery wrap: `SELECT * FROM (GROUP BY ...) WHERE ...`):**
  valid SQL and reuses the derived-table pattern from the join change — but
  `HAVING` is the standard single-statement lowering, avoids a nested query,
  and matches EF Core. Rejected unless a dialect proves `HAVING` unusable.

### `lq` targets the stage, key-only keeps pushdown

Runtime `executeOps` (`where` + `findGroupIntoOp` branch): `rewriteGroupKeyRef`
success → existing pre-group `.where()` (unchanged); failure (aggregate) →
new stage on the grouped rows instead of "need HAVING" fail. Compile
`emitMethodCalls`: same classification, same positions as proposal A — only
the post-group `.where()` becomes the real stage, so knex accepts it.

### Ordering guarantee

HAVING filters *groups*, so it must compose after `groupBy` and before the
terminal projection's row shape is consumed. Chained `.where()` after a
fused `groupBy(...)` on `mem` already filters projected rows — that stays
valid and is *not* the new stage (it filters post-projection rows, which for
the `select { dept: g.key, n: g.count() }` shape coincides, but the stage is
what knex lowers to `HAVING`). Document the distinction; tests pin both.

## Risks / Trade-offs

- [Aggregate re-computation] `HAVING COUNT(*) > 1` + `SELECT COUNT(*)`: most
  dialects compute twice — acceptable (EF Core does the same); no
  materialization change.
- [Expression-IR gaps] Predicates referencing non-aggregate, non-key group
  members (`entries.first().name`) cannot lower to `HAVING` → named reject,
  same as other untranslatable expressions. Parity tests pin the reject.
- [IDB/sheets `groupBy` is client-side] → filter client-side after grouping;
  if the surface groups lazily, buffer-then-filter with the same semantics,
  or explicit reject. Decide per surface in implementation; spec requires
  parity-or-named-reject, not a specific choice.
- [Statement budget] knex must stay at 1 statement for group+having →
  `diagnostics.test.ts` budget assertion.

## Migration Plan

Additive: new stage + lowerings; no existing chain changes shape (a chained
`.where()` after `groupBy(...)` on mem keeps filtering projected rows — the
new stage is only reached via the `lq` aggregate-`where` path or explicit
use). Rollback: revert `lq` targeting (aggregate `where` returns to explicit
reject), leave the stage in place. Docs-site: provider HAVING + LQ
continuation pages.
