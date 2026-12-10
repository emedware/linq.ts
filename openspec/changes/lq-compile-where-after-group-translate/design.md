# Design

## Context

See proposal.md (Why). Current state: `analyzeStructureInner`
(`packages/lq/src/desugar.ts:2310`) rejects any `where` when
`groupIntoPending` is set, with the key-pushdown diagnostic. The runtime
(`executeOps`, `where` branch) does not blanket-reject: `findGroupIntoOp` +
`rewriteGroupKeyRef` pushes key-only `where g.key …` down to a pre-group
`.where()` on the stashed key expression, and only aggregate `where` fails
with "need HAVING". The emitter (`emitMethodCalls`) lowers the terminal
`select` over a pending `group` into one fused `.groupBy(keySel, resultSel)`
(`findPendingGroupOp` + `rewriteGroupAlias`), so a `where` between `group`
and `select` has no chain position today.

## Goals / Non-Goals

**Goals:** give `where` after `group ... into` a chain position in compile
mode — key-only pushes down (parity on both providers), aggregate filters the
grouped rows (mem accepts, knex rejects explicitly).

**Non-Goals:** HAVING lowering on any provider (proposal B); `orderby` after
`into` (stays rejected); touching runtime/`validate-only` semantics.

## Decisions

### Positional lowering, reusing the two existing rewriters

`emitMethodCalls` tracks the pending `group` across ops (mirroring
`findPendingGroupOp`). A `where` seen while a group is pending is classified
with the same rule the runtime uses:

- `rewriteGroupKeyRef(frag, alias, keyFrag)` succeeds (frag references only
  `g.key`) → emit `.where((scopeVar) => (keyExpr-substituted))` *before* the
  fused `.groupBy(...)`. Scope is the pre-group range var, same lambda shape
  the runtime builds (`preLambda` over `gk.scopeVar`).
- `rewriteGroupKeyRef` returns null (bare `g`, `g.count()`, mixed) → emit
  `.where(...)` *after* the fused `.groupBy(...)`, with the fragment rewritten
  by `rewriteGroupAlias` (`g.key` → `key`, `g.<agg>` → `entries.<agg>`).
  Scope is the grouped-row scope (`key` / `entries`); the mem provider
  executes it natively, the knex expression compiler accepts or rejects it
  per its own capability (expected: named reject until B).

**Alternative (keep blanket reject):** status quo — honest but hides the
translatable key-only sub-case. Rejected: the runtime already proves the
split, and users hit the key-only shape most often.

### Gate lift is `where`-only

`analyzeStructure` stops rejecting `where` under `groupIntoPending` but keeps
rejecting `orderby` there (no lowering exists in either position) and keeps
the whole `join`-after-`group ... into` reject. Stub re-run in `compileBody`
stays authoritative: any shape the positional lowering cannot scope still
throws the verbose error instead of emitting.

### Provider diagnostics, not silent divergence

Proposal A adds no knex lowering. If `toKnexExpr` cannot scope the post-group
predicate (it addresses `key`/`entries.*` aliases, not base-table columns),
knex throws its named diagnostic at composition. `mem` executes the same
chain natively, so mem≡runtime parity holds by construction for both
positions; knex≡runtime parity holds for key-only, explicit-reject for
aggregate.

## Risks / Trade-offs

- [Key-expression substitution divergence] The pushed-down key fragment is
  spliced verbatim from analysis; a key the stub re-run accepts but a real
  provider scopes differently would diverge → Mitigation: `compileBody` re-runs
  `desugar` with stubs (belt-and-braces); parity tests pin mem + knex for the
  key-only shape.
- [Users read "emits" as "supported on knex"] Aggregate position fails loudly
  on knex — that is the point of A (honest position, explicit reject) but must
  be documented as such until B lands → Mitigation: spec scenario pins the
  knex reject; docs-site `/lq/plugin` shape list marks the aggregate position
  knex-unsupported.
- [Mixed key+aggregate `where` (`g.key > 1 && g.count() > 2`)] → classified
  aggregate (post-group), not split across positions. Splitting is B-or-later
  work; document the classification rule.

## Migration Plan

Additive: a shape that failed the build now emits. Rollback: restore the
`groupIntoPending` where-gate (one condition). Docs-site `/lq/plugin`
narrowing: key-only position compiles everywhere; aggregate position mem-only
until B.
