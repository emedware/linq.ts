# TODOs

## Before publish

- google sheet dogfood finish & smooth
- lq fallbacks

## Whenever

- extensions: other editors than vscode?
- dogfood
- cachedProvider
- graphql provider? other providers?
- review EFlight
- find a way to give whole predicates in placeholders ?
- dates standardization

## lq compile coverage (what compile mode accepts vs rejects — no silent fallback)

`compile` emits `.bind()`-carrying method calls (`where u.age > ${min}` →
`__emit.from(users).bind({ min }).where((u) => (u.age > min))`; complex
expressions emit a `const __vN = (expr)` + `.bind({ __vN })`). Anything it
rejects throws a verbose build error — the `lq` tag is never kept as-is.
Invalid shapes fail with the runtime-identical validation diagnostic; the
structural four below fail with a WHY diagnostic (restructuring hint).
`validate-only` mode and the runtime tag accept all valid shapes, including
the four below.

### Valid-but-uncompilable (verbose compile error, runtime + validate-only OK)

- Second `from o in c.orders` where `c` is used by a later clause (pair-carry
  only lowers when the outer dies at that clause) — materialize the later use
  with `toArray()` first.
- `join` after `group ... into`, scalar-`into` joins, and left-join after any
  `into` continuation (key-rebasing is runtime-only) — project with `select`
  first, or materialize. Inner joins (incl. `join ... into g` groupJoin fused
  at `select`) after a `select ... into` continuation now compile: identity
  `select u into a` emits as a scope rename, object projections emit the
  projection chain (knex wraps as a derived table). Scalar
  `select u.age into a` joins keep the WHY reject.
- `where` after `group ... into` (key-pushdown is runtime-only) — project
  with `select` first. (`where` after `select ... into` emits as a chained
  call.)
- Stub re-run divergence safety net: analysis accepted but `desugar` with
  stub values throws — compile error with the underlying diagnostic, never a
  diverging emit.

### Everything else invalid fails the build (no fallback ever existed)

- Second-`from` placeholder source / bare member / non-member expression /
  unknown outer; `from` after a terminal `select` / `let`-before-2nd-`from` /
  `from` after pending `join` (subquery); `join` member-path source;
  `join ... into g` colliding with a range var; chained joins before the
  pending select; `DefaultIfEmpty` mismatch / no pending join / unparseable
  default; `join` after `group ... into`; `orderby` after any `into`;
  unparseable fragments; cyclic `let` (surfaces earlier as unknown-range-var);
  no terminal `select` / bare `group`; first-clause-not-`from`; empty
  template; `distinct`/`skip`/`take` (no such clause).
- Writes: all invalid shapes are build errors (`delete` + `select`, missing
  object `select`, `orderby`/`join`/`group`/`let`/2nd-`from` inside,
  `update` scalar `select`); scalar-select insert mismatch is an execution
  error (`assertScalarInsertable`).