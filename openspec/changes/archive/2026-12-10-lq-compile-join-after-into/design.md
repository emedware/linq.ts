# Design

## Context

See proposal.md (Why). Current state: `analyzeStructureInner`
(`packages/lq/src/desugar.ts:2303`) rejects any `join` when
`groupIntoPending || selectIntoCount > 0` with the key-rebasing diagnostic.
The emitter (`emitMethodCalls:2854`) handles `join` via a stash fused at the
terminal `select`, emitting `.join(inner, ok, ik, resultSel)`. The knex provider
lowers that to `joinRaw` scoped on `{ outerAlias: state.rootAlias }`
(`packages/knex/src/engine.ts:623`), while `.select()` only replaces the
projection (`toKnexSelect`). Precedent: a grouped outer entering a join is
already wrapped via `wrapSelfAsSubquery` → `from((sql)) as __sqoN`
(`packages/knex/src/index.ts:1116-1150,1231`).

## Goals / Non-Goals

**Goals:** inner `join` (and `join ... into g` groupJoin fused at `select`)
after `select ... into` compiles with mem≡knex≡runtime parity, for identity
and computed projections.

**Non-Goals:** `join` after `group ... into` (real GROUP BY + JOIN); left-join
(`DefaultIfEmpty`) after `into`; key-rebase by expression substitution (option
1) — this change takes option 2 (wrap) only.

## Decisions

### Wrap the projected outer as the join's left side (option 2)

After `select <expr> into a`, the emitted chain calls a provider-aware wrap so
the left side is addressable under the derived alias before `.join(...)`:

- **knex:** emit over `from(projectedSql) as __sqN` (reuse
  `wrapSelfAsSubquery`-style lowering): outer keys written against `a.*`
  compile to `__sqN.*`, not the base-table alias. New scope plumbing mirrors
  the grouped-outer path (`outerNeedsWrap` → `rootAlias` swap).
- **mem:** no wrap needed — chained `.select(expr).join(...)` already reads
  real projected objects; emit the plain chain so mem output is unchanged in
  shape.
- **Alternative (key-rebase by substitution, option 1):** inline the
  `into`-expression into the outer key (`a.id` → `u.deptId + 1`). Rejected:
  requires a general expression substituter in the provider-blind emitter and
  duplicates runtime fusion logic; wrap reuses the existing, tested subquery
  pattern instead.

### Gate lift is narrow: inner joins after `select ... into` only

`analyzeStructure` keeps rejecting `join` when `groupIntoPending` is set, and
keeps rejecting left-join-after-`into`. The lifted case is exactly
`selectIntoCount > 0 && join.kind == inner/groupJoin-pending-select`. Stub
re-run (`desugar` with stubs in `compileBody`) stays authoritative: any shape
the wrap cannot lower still throws the verbose diagnostic, never a diverging
emit.

### Alias discipline

Derived aliases reuse the existing disjoint namespaces (`__sqN` for subquery
roots vs `__jN` for join inners). `selectIntoCount` chains nest: a second
`select ... into` after the join re-projects from the joined row shape; no
alias reuse across nesting levels.

## Risks / Trade-offs

- [Composed-outer SQL budget] Single-statement guarantee must hold: the wrap
  embeds one subquery, no extra round trip → verify via `executedQueries`
  statement-budget tests.
- [Scalar `into` (`select u.age into a`)] The derived table is a single `value`
  column (`toKnexSelectScalar`); the join key `a` must address that column —
  if the scalar path cannot scope cleanly, reject scalars in this change with
  the WHY diagnostic and cover objects first → Mitigation: parity test for
  the scalar case pins either parity or the explicit reject.
- [Masked-parse accepts, stub-run rejects] → unchanged belt-and-braces:
  `compileBody` re-runs `desugar` with stubs; divergence still returns the
  verbose error.

## Migration Plan

Additive: a shape that failed the build now emits; no existing emission
changes. Rollback: restore the `selectIntoCount` join gate (one condition),
wrap code paths go dead. Docs-site `/lq/plugin` uncompilable-shape list
narrows accordingly.
