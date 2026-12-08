# Design

## Context

See proposal.md (Why). Current state: `analyzeStructureInner` (`packages/lq/src/desugar.ts:1990`) gates emission; `parseable()` runs `acorn` over NUL-marked fragments, so any `\0N\0` marker fails the probe and forces `null` → runtime `lq` fallback. Emission (`emitMethodCalls:2422`, `emitWriteCall:919`) already splices verbatim `exprs[N]` and binds `__vN` single-evaluation — the gate is stricter than the emitter. `checkWriteSelectObject:401` already masks markers to `0` for its parse check; reads never got the same treatment. `compileBody` (`plugin.ts:277`) re-runs `desugar`/`validateWriteTemplate` with stubs as belt-and-braces: any widened shape that diverges still returns `null`.

## Goals / Non-Goals

**Goals:** widen emission to the four zero-runtime groups (value placeholders, longer `from` chains, `let` order/collision, double `orderby`); keep every invalid shape a build error.

**Non-Goals:** no `__pair.__outer` scope rewrites, no HAVING lowering, no knex free-var binding, no new runtime entry.

## Decisions

### Mask-then-parse for value placeholders (mem/sync emit, knex falls back)

Mask `\0N\0` → `0` before `parseable()`/`checkIdents` in `analyzeStructureInner` (mirror `checkWriteSelectObject`), splice verbatim `exprs[N]` at emit. `desugar` stub re-run stays authoritative: `analysisPlaceholders` already passes `0` for expression slots, so a fragment that parses masked but fails `core/provide` still returns `null`. Mem/sync lambdas close over `__vN` — always valid JS. Knex: free variable `min` must lower to a `?` binding via `core/parse`; if `parsePredicate` rejects the free var, stub re-run throws → `null` → runtime fallback preserved. No knex code touched.

### Third-`from` / post-`select` as chained continuation

`selectSeen=true` currently hard-returns `null`. New: after a terminal `select`, a further `from o in <member>` / `where` emits `.selectMany(...)` / `.where(...)` on `__result` scope, same as `selectInto` continuation does today (`selectInto:2530` resets scope to `intoVar`). Invalid continuations (placeholder source, reused outer later — existing `outerUsedLater` probe) stay `null` → build error path unchanged.

### `let` alpha-rename + order-independence

`lets` is already a textual map expanded by `applyLets` before parse/emit. Collision (`rangeVars.has(name)`) currently returns `null`; new: fresh-name the `let` (`name$1`) and rewrite later mentions — pure analysis-time rename, no emission change. Use-before-def: `expandLets` already substitutes in clause order; move expansion to whole-body fixpoint before per-clause probes (still textual, no evaluation). Unparseable rhs stays a build error via `validateBody`.

### Double `orderby` keeps last

Runtime `orderBy` replaces (`mem-linq` orderStage buffers + sorts). Emission: when a second `orderby` op arrives, drop the earlier `orderby` parts and keep the last key list. `knex` same (`orderBy` → `ORDER BY` overwrite at SQL build). Three lines in `emitMethodCalls`.

## Risks / Trade-offs

- [Masked-parse accepts, stub-run rejects] → still `null`, same as today. Mitigation: belt-and-braces unchanged; parity tests per shape.
- [Knex free-var `min` silently becomes a column ref] → stub `desugar` with numeric stubs parses `0` as literal, real value as column — divergence risk. Mitigation: knex keeps the old strict gate (no masking) until `core/parse` free-var binding is proven; mem/sync take the widened path behind a root-kind check in `compileBody`.
- [Longer chains bloat emit state machine] → cap at the shapes `selectMany` already supports (`outer.member`); anything else stays `null`.

## Migration Plan

Additive: previously-falling-back templates now emit; previously-emitting output unchanged (masking only widens `null`→emit, never changes an existing emit). Rollback: revert gate, fallbacks return.
