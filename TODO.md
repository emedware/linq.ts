# TODOs

## Before publish

- sync could still wish to have a RO version???
- google sheet dogfood finish & smooth
- optimize so that simple R-O array fun (with lq-bundle plugin) can be worth - have a fixture (dogfood) doing that for bundle size increase calculation

### Docs

- "LinQ-based ORM" - reformulation + icon
- playground
- doc pages/section? Differences with linq (partial predicates, cud, lq-receiver-projection)
- extension kit in docs: howto create a provider

## Whenever

- extensions: other editors than vscode?
- dogfood
- cachedProvider
- graphql provider? other providers?
- review EFlight
- find a way to give whole predicates in placeholders ?

## lq fallbacks

1. **Anything that fails runtime validation.** The analysis runs the same clause splitter/sequence checks; any desugar error means `null`. So invalid queries "fall back" in the sense that validation errors surface at build time from `validateSource`, and compile leaves them alone. Valid-but-unemittable shapes below are the interesting ones.
2. **Value placeholders in expression position** — `where u.age > ${min}`, `select { n: ${k} }`. The static gate rejects NUL markers (only whole-`in ${src}` source placeholders allowed); covered by an explicit test (`lq-compile.test.ts:217`: both receiver-shorthand and plain-object forms validate clean, emit nothing, runtime rows match).
3. **Second `from` that isn't a member access** — `from c in ${a} from o in ${b}` only compiles as `from o in c.orders` (`outer.member` shape); anything else (placeholder source, reused outer var later) → fallback.
4. **Third `from`, or any clause after a terminal `select`** → fallback.
5. **`let` before a second `from`; `let` whose name collides with a range var; `let` with an unparseable expression** → fallback (runtime handles them).
6. **Double `orderby`** (`orderby a orderby b`) — runtime replaces semantics; no single-chain emission, so compile skips it (explicit test in `lq-plugin-grammars.test.ts:87`).
7. **`orderby`/`where`/`join` after an `into` continuation** (`select … into g …`, `group … into g …`) — alias/aggregate lowering and key-pushdown are runtime-only → fallback. (`where`/`orderby` *before* the `into` still compile.)
8. **Join with a non-placeholder or member-path source, chained joins before the pending select, left-join shape mismatches** (group var mismatch, `fromCount > 2`) → fallback.
9. **Unparseable fragments** — any `where`/`orderby` key/`select`/`let`-rhs/`join`-key fragment that doesn't parse as JS after `let`-expansion → fallback (conservatively keeps runtime behavior).
10. **`select` with duplicate output keys or an unresolvable receiver** (`u.{…}` where `u` isn't a visible range var) → fallback.
11. **No terminal `select`, or last op isn't `select`/`group`** → fallback.

**Writes** (`analyzeWriteStructure` → `null` → runtime tag with `constructLqWrite`):

- Scalar `select e` (the one you just hit), `delete` with any `select`, missing terminal object `select`, `orderby`/`join`/`group`/`let`/second-`from` inside a write template, source-driven update/delete without `on … equals …` keys.
- Non-primitive value placeholders in expression position (same rule as reads — caught at emission validation, falls back rather than half-compiling).

**Belt-and-braces in `compileBody` itself** (`plugin.ts:260-292`): even after analysis succeeds, it re-runs `validateWriteTemplate` with stub targets (writes) or `desugar` with stub sources (reads) — any throw → `null`. So emission can never diverge from what the runtime tag would do; that's the "never silently diverging" guarantee in the spec.

Net: the fallback set = **anything with value placeholders in expressions, post-`into` query surgery, multi-source shapes beyond one member-`from`, and write shapes outside the strict head/filter/object-select grammar**. Everything else compiles to parser-free output.