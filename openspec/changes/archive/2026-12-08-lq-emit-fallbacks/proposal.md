# Proposal

## Why

`lq-build` in `compile` mode must erase templates so bundles never import the `@linq.ts/lq` runtime — but `analyzeStructure()` still returns `null` for shapes that need no runtime at all. Value placeholders in expression position (`where u.age > ${min}`, `select { n: ${k} }`), third-`from` / clause-after-`select` chains, `let` ordering/collision/unparseable-rhs conservatism, and double `orderby` all fall back to the raw `lq` tag, which drags `desugar` (~123k) + `parser` (36k) + `acorn` (247k) + `core/provide` (21k) into the bundle. The `lq-sync` dogfood target (insert even numbers Set→Set, display `2,4,6,8`) is fully analyzable today, but any app touching these everyday shapes pays the parser anyway.

## What Changes

- Widen the static gate so value placeholders in expression position compile: mask NUL markers for the `parseable()` probe (same `0`-masking `checkWriteSelectObject` already uses), splice verbatim `exprs[N]` at emit (existing `splice()`), keep single-evaluation `__vN` bindings. Mem/sync emit; knex keeps runtime fallback unless `core/parse` binds free variables.
- Emit third-`from` and clause-after-`select` as chained `selectMany`/`where` continuations (or keep them as build errors where the shape is invalid — never a silent runtime fallback for invalid queries).
- Resolve `let` conservatism at analysis time: order-independent textual expansion, alpha-rename on range-var collision, unparseable rhs stays a build error.
- Emit double `orderby` as replace-semantics (keep last key list), matching the runtime.
- Keep invalid shapes as build errors (`no terminal select`, duplicate output keys, unresolvable receiver, `delete`+`select`, missing object `select`, `orderby`/`join`/`group`/`let`/2nd-`from` inside writes, missing `on`/`equals`): validation errors, not fallbacks. Scalar `select e` insert stays rejected pending a `core` scalar-table contract.
- Non-goals: pair-scope `__pair.__outer` rewrites (non-member 2nd-`from`, post-`into` surgery, chained joins/HAVING), unparseable-fragment execution, any knex lowering change, any new runtime entry (`lq-essential` is a separate TODO track).

## Capabilities

### New Capabilities

None — emission slice widened inside the existing plugin contract.

### Modified Capabilities

- `lq-build-plugin`: compile-mode emission covers value placeholders in expressions, longer `from` chains, `let` alpha/order shapes, and double `orderby`; invalid shapes remain build errors (never runtime fallbacks).

## Impact

- `packages/lq/src/desugar.ts` — `analyzeStructureInner` gate + `emitMethodCalls`/`emitWriteCall` paths only (node-only plugin input; runtime tag untouched).
- `packages/lq/src/plugin.ts` — `compileBody` belt-and-braces unchanged (still re-runs `desugar`/`validateWriteTemplate` with stubs, `null` on throw).
- `packages/lq/tests/lq-plugin-grammars.test.ts`, `lq-compile.test.ts` — parity cases for each newly emitted shape.
- No bundle impact for apps: less fallback = fewer `@linq.ts/lq` runtime imports. No `core` change.
