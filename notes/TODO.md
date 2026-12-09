# TODOs

## Before publish

- google sheet dogfood finish & smooth
- optimize so that simple R-O array fun (with lq-bundle plugin) can be worth - have a fixture (dogfood) doing that for bundle size increase calculation
- build/sync: add mem-cud when lq compiles a cud kw
- 
### Docs

- playground

## Whenever

- extensions: other editors than vscode?
- dogfood
- cachedProvider
- graphql provider? other providers?
- review EFlight
- find a way to give whole predicates in placeholders ?

## lq concerns

((__base) =>
  (__base !== null &&
  typeof __base === "object" &&
  typeof __base.where === "function" &&
  typeof __base.select === "function"
    ? __base
    : from(__base)
  ).join(
    departments,
    (u) => u.department,
    (d) => d.name,
    (u, d) => ({ user: u.name, dept: d.name }),
  ))(users);
  
1- check if `from` needed also for join
2- make sure `from` is available when bundling
3- all this noisy check could be in a small lq-build-common

## lq fallbacks (compile coverage: what stays on the runtime tag)

`compile` emits verbatim method calls; anything below keeps the `lq` tag
(and its `desugar`/`acorn` runtime). Invalid shapes fail the build instead —
a fallback is a *valid* template the emitter skips.

### Value placeholders in expressions (opt-in)

- `where u.age > ${min}`, `select { n: ${k} }`, and any fragment with a NUL
  marker outside a whole-`in ${src}` source.
- Default: fallback (knex lowers lambdas through `parsePredicate`, which
  rejects free identifiers). Opt in per mem/sync app with
  `lqPlugin({ allowValuePlaceholders: true })`; the stub re-run stays
  authoritative.

### Second `from` that isn't `from <v> in <outer>.<member>`

- Placeholder source (`from o in ${b}`), bare member (`from o in orders`),
  non-member expression, or outer not a visible range var.
- `from o in c.orders` where `c` is used by a later clause (pair-carry only
  lowers when the outer dies at that clause).

### Joins

- Join source not exactly one `${...}` placeholder, or a member-path source
  (only the second-`from` form takes member paths).
- Unparseable `on`/`equals` keys; `join ... into g` where `g` collides with a
  range var; chained joins before the pending select (`fromCount > 2`).
- `join` after any `into` continuation; `DefaultIfEmpty` with a group-var
  mismatch, an unparseable default, or without a pending `join ... into`.

### `into` continuations (`group ... into g`, `select ... into g`)

- `where` / `orderby` / `join` after `group ... into` (key-pushdown and
  alias/aggregate lowering are runtime-only). `where` after `select ... into`
  emits; everything else after it falls back.
- `orderby` after any `into` (alias/aggregate lowering is runtime-only).

### Fragments that don't parse as JS

- Any `where` / `orderby` key / `select` / `let`-rhs / join-key / `into`
  expression that fails `parse()` after `let`-expansion (conservatively keeps
  runtime behavior instead of emitting a broken lambda).
- Cyclic `let` bindings (`a` → `b` → `a`): fixpoint expansion gives up, falls
  back.

### Structural

- No terminal `select` / last op isn't `select` / bare `group` (runtime
  accepts, emitter needs a projection to lower).
- First clause isn't `from`; empty template.
- Clause after a terminal `select` that isn't a member `from` continuation.
- Second `from` after a terminal `select`.
- Stub re-run divergence: analysis accepted but `desugar`/validation with
  stub values throws (e.g. knex-untranslatable lambda, scalar `select` on a
  provider root) — belt-and-braces `null`, never a diverging emit.

### Writes

- Non-primitive value placeholders in expression position (emission
  validation rejects rather than half-compiling).
- Scalar-select insert mismatch is an execution error, not a fallback
  (see scalar tables below): scalar rows into an object table, or object
  rows into a scalar table.
- Everything else invalid fails the build: `delete` + `select`, missing
  object `select`, `orderby`/`join`/`group`/`let`/2nd-`from` inside a write,
  missing `on`/`equals` keys, scalar `select` for `update`.

### Scalar tables (`Set<number>` et al — shipped)

- `core` routing admits scalar collections as tables: `scalarCollectionKind`
  probe (homogeneous `number|string|boolean|bigint`; mixed/nullish/empty stays
  read-only) beside `isObjectCollection`. Types stay object-bound except via
  `fromScalar` (mem/sync shared, returns `MemTable`/`SyncMemTable` over a
  cast); knex/IDB/sheets keep `Entry extends object`; plain `from` keeps the
  read-only root. Runners unchanged (`structuredClone` clones scalars);
  `assertScalarInsertable` rejects kind mismatch at execution
  (scalar↔object, heterogeneous rows).
- lq gate accepts scalar selects (`select e` / `select e.n`) for insert only;
  `update` keeps the object-literal rule. Runtime + compiled emit share the
  skip-`parseObject` path (knex scalar still fails stub re-run → runtime).
- Fixture `main.ts` is scalar end to end (`Set<number>` → `Set<number>`,
  `where e % 2 === 0 select e`, `orderby n select n`) — 100,204 B / 34,345 B
  min (gzip 23,546 / 8,553).
- `selectMany` promoted to the `Queryable` interface (mem-only): mem runs it,
  table delegates, knex/IDB/sheets stubs throw, write-only rejects. Chained
  `.select().selectMany()` now typechecks on async roots.
