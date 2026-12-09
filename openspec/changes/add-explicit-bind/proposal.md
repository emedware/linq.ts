# Proposal

## Why

`from(entries).where((e) => e.stuff > k)` is legit JS but untranslatable on knex: the parser sees a free identifier `k` and rejects it, while mem runs the closure fine. The `lq` compiler is provider-blind, so it cannot emit one shape that works on both. Value placeholders (`${k}`) hit the same wall and today need a per-app opt-in flag that still leaves hand-written chains untranslatable.

## What Changes

- Add an explicit `.bind()` operator on queryables: `from(entries).bind({ k }).where((e) => e.stuff > k)`.
- `bind` maps binding **names to snapshotted values**, evaluated at the call site in the ambient scope. Any object form works identically at runtime (shorthand `{ k }` or aliasing `{ v: k }`) — the received object carries no spelling. Only the `lq` compiler constrains its own output: shorthand for bare identifiers, global `__vN` synthetics otherwise.
- Bound names become additional roots in every lambda parser (`parsePredicate`, `parseValue`, `parseObject`, scalar/join/group variants): a bound identifier lowers to a bound parameter (`?`), exactly like an inlined literal does today.
- Precedence: lambda params shadow bind keys; bind keys shadow nothing else; binding a name that collides with a range/`let` name is a build error.
- The `lq` compiler emits `.bind()` automatically: identifier placeholders (`${k}`) emit `.bind({ k })`; complex placeholder expressions (`${k + 1}`) emit a global-counter synthetic (`.bind({ __v0 })` fed by `const __v0 = (k + 1)`), so the `where` lambda stays untouched.
- Providers: knex/IDB/sheets honor bindings as parameters; mem/sync honor snapshot semantics (frozen at `bind`, not live closure).

## Capabilities

### New Capabilities

- `explicit-bind`: Explicit closure-value bindings for remote-compiled lambdas (bind operator, parser scope threading, snapshot semantics, compiler emission).

### Modified Capabilities

- `expression-language`: Parse entry points accept an explicit bindings scope; free-identifier rule gains the "unless bound" exception.
- `lq-build-plugin`: Value placeholders compile via emitted `.bind()` instead of the `allowValuePlaceholders` opt-in gate.

## Impact

Core queryable API (new `bind` operator + binding state on `ATable`/queryables), all lambda parsers (`parsePredicate`/`parseValue`/`parseObject`/scalar/join/group) gain a scope parameter, knex/IDB/sheets engines lower bound identifiers to parameters, mem/sync freeze snapshot semantics, `lq` compiler replaces the opt-in gate with `.bind()` emission, `notes/TODO.md` fallback section shrinks to structural cases only. No new expression compiler: bound identifiers reuse the existing `DbAtom`-literal path.
