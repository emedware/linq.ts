# Design

## Context

See proposal.md (Why). Current state shaping this design:

- `toDbValue(node, variableMap)` (core/nodes.ts) already threads a name→`DbValue` map; `parseValue` seeds it with `__outer`/`__inner` sentinels, `parseGroupResult` with `__key`/`__items`. But `parsePredicate` — the `where` path every provider uses — always passes `{}` (core/parse.ts:86), so any bare identifier throws "free identifier".
- `bind` state must live on the queryable chain: `ATable` carries it (per discussion point 1), cloned through every operator, handed to parsers at each lambda boundary.
- The `lq` compiler already collects placeholder exprs verbatim and knows whole-source vs expression positions. Today it masks expression markers for the probe; with `bind` it emits them instead.
- Settled in-conversation: names-not-spelling (any object form binds identically; only the `lq` compiler constrains its own output to shorthand + `__vN` synthetics), early binding documented, snapshot semantics documented, lambda-params-shadow-bind, scalar-only values, no regex identifier discovery (compiler uses synthetic `__vN` with a global counter).

## Goals / Non-Goals

**Goals:** one emitted shape (`.bind(...).where(...)`) identical on all providers; hand-written chains gain knex-capable closure values; compiler drops the `allowValuePlaceholders` opt-in.

**Non-Goals:** no new expression compiler (bound identifiers reuse the `DbAtom`-literal lowering); no computed-member binds (`e[k]` stays an error); no live-closure semantics on remote providers; no typo-proofing beyond the free-identifier hint.

## Decisions

- **Names, not spelling.** `bind` receives a plain object — `{ k }` vs `{ k: k }` are indistinguishable at runtime (same keys, same values), so no spelling rule is enforced on hand-written chains. The documented convention is shorthand (`.bind({ k })`); aliasing (`.bind({ v: k })`) binds under `v` identically. What *is* enforced: identifier-shaped keys, no `__`-sentinel prefix, no range/`let` collision. Only the `lq` compiler constrains its own output (shorthand + `__vN` synthetics, never computed keys/spreads) so emitted code stays greppable. Alternative (reject aliasing) rejected: unenforceable — only `` lq`...` `` templates are parsed, never `from(...).bind(...)` chains.
- **Snapshot at bind, stored on chain state.** Each `bind` clones with `bindings: { ...prev, ...snapshot }`; re-binding overwrites (last-wins, documented). Alternative (live lookup at terminal) rejected: remotes prepare SQL before terminals stream; snapshot matches prepared-statement semantics and keeps mem/knex identical.
- **Thread scope as `Record<string, DbValue>` seeded from scalars.** At each operator, bound names become `DbAtom(value)` merged *under* the lambda-param/sentinel map (params win). Rationale: `toDbValue` needs `DbValue` — `DbAtom` is the inlined-literal node, so bound identifiers share all downstream SQL/client lowering with zero engine changes. Alternative (`DbBound` node) rejected: doubles every engine's operand handling for no semantic difference.

- **Scalar-only enforced at `bind`, not at parse.** `bind` validates `number | string | boolean | null | undefined` immediately and throws naming the rule. Rationale: fail at the site the user controls; parsers then assume `DbAtom`-safe values.
- **Collision = error, not shadowing (across layers).** Lambda param shadowing a bind key: allowed, param wins (standard JS scoping). Bind key colliding with a visible range/`let` name or a `__`-sentinel: throw at `bind`. Rationale: cross-layer shadowing is a footgun; within-layer (lambda over bind) is legible JS.
- **Compiler emission: bare identifier → named bind; complex expr → global synthetic.** `isBareIdentifier(expr)` (trivial identifier-shape check, no parsing — a single identifier has no member/key/string/scope ambiguity) emits `.bind({ k })`; anything else emits `const __vN = (expr)` with a module-global counter plus `.bind({ __vN })`, and the `where` fragment references `__vN` (same single-substitution the compiler already performs for `let`). Rationale: per discussion, no regex/AST discovery of identifiers inside complex exprs — verbatim eval + synthetic key is uniform and total. Global counter (not per-queryable) so two templates in one file never collide; `__`-prefix is reserved so range-var collision is impossible by construction.
- **Remove `allowValuePlaceholders`; keep the four structural errors.** With `bind` emission, the placeholder gate dissolves: mem and knex both accept bound identifiers. The opt-in flag, its `AnalyzeOptions` plumbing, and its tests are deleted. Pair-carry / `join`-after-`into` / `where`-after-`group-into` / stub-divergence stay verbose errors (orthogonal runtime-only semantics, unaffected by bindings).

## Risks / Trade-offs

- [Risk] Bind-before-use ordering in hand-written chains (`.where(...).bind(...)` parses before the scope exists) → Mitigation: free-identifier error names the missing key and suggests moving `.bind` earlier; document "bind first" in the operator JSDoc and docs-site.
- [Risk] `null`/`undefined` binding semantics differ (SQL `IS NULL` vs JS `>` coercion) → Mitigation: reuse the existing null-lowering per operator; `bind({ k: null })` behaves exactly like an inlined `null` literal today — no new semantics.
- [Risk] `mem` today runs lambdas natively; snapshot lookup changes observable behavior for mutated-after-bind code → Mitigation: mem consults the stash at operator execution (frozen rows, not live closure) — specified identically in the spec scenario; a migration note in docs-site.
- [Risk] Global `__vN` counter leaks across compilations in watch mode → Mitigation: monotonic module counter, never reused within a process; collisions impossible, output stability not promised (build artifact, not API).