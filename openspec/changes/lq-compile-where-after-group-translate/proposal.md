# Proposal

## Why

`lq-compile` rejects every `where` after `group ... into` with "key-pushdown is
runtime-only", even though the runtime tag itself splits the shape in two:
key-only filters (`where g.key > 1`) push down to a pre-group `.where()`, and
only aggregate filters (`where g.count() > 1`) fail with "need HAVING". The
compiler's blanket reject hides a translatable sub-case behind an
untranslatable one. Proposal A translates both positions honestly: key-only
`where` compiles to the same pre-group pushdown the runtime performs, and
aggregate `where` compiles to a post-group filter position that providers
accept or reject explicitly per their own capability (mem filters projected
groups; knex rejects with a named diagnostic until HAVING lands).

## What Changes

- `analyzeStructure` lifts the `groupIntoPending` gate for `where` (and keeps
  it for `orderby`, which has no lowering either way).
- `emitMethodCalls` lowers `where` after `group ... into g` positionally:
  - `where` mentioning only `g.key` (via the existing `rewriteGroupKeyRef`
    rule: `g.key` → `(keyExpr)`, anything else is not key-only) emits a
    pre-`groupBy` `.where()` on the pre-group scope — the same pushdown the
    runtime performs.
  - `where` mentioning anything else (`g.count()`, bare `g`, mixed key +
    aggregate) emits a post-`groupBy` `.where()` on the grouped-row scope
    (`key` / `entries.*` after `rewriteGroupAlias`).
- Runtime tag and `validate-only` behavior are unchanged: key-only still pushes
  down, aggregates still fail with "need HAVING" at runtime. Only the compiler
  stops hiding the second position — it emits it and lets each provider accept
  (`mem`) or reject with its own explicit diagnostic (`knex` until proposal B
  lands).
- **BREAKING (compile-mode only):** templates that failed the build now emit.
  Emitted aggregate-`where` chains execute on `mem` and fail loudly on `knex`
  with a provider diagnostic (never silent divergence).

## Capabilities

### Modified Capabilities

- `lq-build-plugin`: compile emission slice gains positional `where` after
  `group ... into` (key-only → pre-group pushdown; aggregate → post-group
  filter position, provider-accepted or provider-rejected).

## Impact

- `packages/lq/src/desugar.ts`: `analyzeStructure` (lift the `where` gate),
  `emitMethodCalls` (positional lowering via the two existing rewriters),
  `explainReadFallback` (reject shrinks to `orderby`-after-`into` + genuinely
  unanalyzable shapes).
- `packages/knex` (diagnostic only): post-group `.where()` on the grouped
  shape rejects with a named "HAVING not supported" diagnostic if the
  expression compiler cannot scope it — no new lowering in this change.
- Tests: mem parity for both positions; knex parity for key-only pushdown +
  explicit-reject pin for aggregate position.
