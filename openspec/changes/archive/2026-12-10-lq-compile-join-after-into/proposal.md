# Proposal

## Why

`lq-compile` rejects every `join` after an `into` continuation (`select ... into` or
`group ... into`) with "key-rebasing is runtime-only". On `mem` the naive
`.select(...).join(...)` chain would be correct, but on `knex` it is not: `.select()`
replaces the projection on a single `QueryBuilder` instead of creating a derived
table, so the join key scopes to the base-table alias and computed `into`
expressions (`select { id: u.deptId + 1 } into a`) are lost or misresolved.
The compiler is provider-blind and splices fragments verbatim, so it cannot
prove parity — it rejects rather than emit a chain that diverges on one provider.

## What Changes

- Allow `join` (inner; incl. `join ... into g` groupJoin which terminates at `select`)
  after a `select ... into` continuation in compile mode, by wrapping the
  projected outer as an addressable derived table on providers that need it
  (knex: reuse the existing `wrapSelfAsSubquery` / `from(subquery) as alias`
  pattern already used for grouped outers; mem: plain chained `.select().join()`).
- Key expressions written against the `into` alias (`a.id`) keep working: they
  are lowered against the derived table's alias/scope, not the base table.
- `join` after `group ... into` stays rejected (grouped outer + join is real
  `GROUP BY` + `JOIN` semantics, a separate lowering problem).
- Left-join (`from ... DefaultIfEmpty`) after `into` stays rejected in this
  change (separate lowering; can follow up).
- Runtime tag and `validate-only` behavior are unchanged.

## Capabilities

### Modified Capabilities

- `lq-build-plugin`: compile emission slice gains `join` after `select ... into`
  continuations via the derived-table wrap; the WHY-reject for that shape is
  narrowed to `group ... into` (and left-join-after-`into`).

## Impact

- `packages/lq/src/desugar.ts`: `analyzeStructure` (lift the `selectIntoCount`
  join gate for inner joins), `emitMethodCalls` (emit the wrap + join with
  `into`-alias scope), stub re-run stays authoritative.
- `packages/knex`: derived-table outer support for the emitted shape
  (same pattern as the existing grouped-outer wrap); no new public API.
- Tests: `packages/lq/tests/lq-compile.test.ts` + knex parity coverage for
  identity (`select u into a`) and computed (`select { id: ... } into a`) projections.
