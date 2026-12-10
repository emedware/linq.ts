# Spec Delta

## MODIFIED Requirements

### Requirement: Compile mode with verbose errors (never silent)

The system SHALL offer an opt-in `compile` mode emitting the equivalent
`from(…).where(u => …).select(u => …)` call sequence with sourcemaps; anything
not statically analyzable SHALL throw a verbose build error — never kept as a
runtime `lq` tag as-is. Invalid shapes report the runtime-identical validation
diagnostic; valid-but-uncompilable shapes (pair-carry second-`from` with later
outer use, `join` after `group ... into` (scalar-`into` joins and left-join
after any `into` stay rejected),
`where` after `group ... into`, stub re-run divergence) report WHY they don't
compile with a fix hint.

#### Scenario: Compiled output parity
- **WHEN** compiling `` lq`from u in ${users} where u.age > 25 select u.name` ``
- **THEN** the emitted calls return byte-identical rows to the runtime tag on both
  providers.

#### Scenario: Compiled continuation parity
- **WHEN** compiling `` lq`from u in ${users} where u.age > 20 select u.age into a where a > 30 select a` ``
- **THEN** the emitted calls return byte-identical rows to the runtime tag on both
  providers.

#### Scenario: Uncompilable shape throws WHY
- **WHEN** compiling a valid-but-uncompilable shape (e.g. `where` after `group ... into`)
- **THEN** the build fails with a diagnostic naming the reason and the fix
  (project with `select` first), and `validate-only` mode passes the same file.

### Requirement: Compile emission slice

Compile emission SHALL cover `select … into` continuations, `join` after a
`select … into` continuation (inner join, incl. `join ... into g` groupJoin
fused at the terminal `select`, via the object-projection chain so the
`into`-alias keys address the projected rows on every provider), value placeholders
in expression position (emitted `.bind()` on async, hoisted `const` snapshots
on sync), longer `from` chains as
`selectMany` continuations, collision-renamed `let` bindings, and double
`orderby` with replace semantics; shapes outside the supported slice throw a
verbose compile error.

#### Scenario: Value placeholders compile
- **WHEN** compiling `` lq`from u in ${users} where u.age > ${min} select { n: ${k} }` `` over a memory root
- **THEN** the emitted calls declare the placeholder snapshots (`.bind()` on async, hoisted `const` on sync), evaluate each once at construction, and return byte-identical rows to the runtime tag.

#### Scenario: Longer from chains compile
- **WHEN** compiling a third-`from` member chain or a clause after a terminal shape that maps to a `selectMany` continuation
- **THEN** the emitted chain returns byte-identical rows to the runtime tag.

#### Scenario: Join after select into compiles with parity
- **WHEN** compiling `` lq`from u in ${users} select u into a join d in ${depts} on a.deptId equals d.id select { user: a.name, dept: d.name }` ``
- **THEN** the emitted calls return byte-identical rows to the runtime tag on both providers.

#### Scenario: Join after computed into projection compiles with parity
- **WHEN** compiling `` lq`from u in ${users} select { id: u.deptId + 1 } into a join d in ${depts} on a.id equals d.id select { dept: d.name }` ``
- **THEN** the emitted calls return byte-identical rows to the runtime tag on both providers.

#### Scenario: Join after group into stays unsupported
- **WHEN** validating a `join` after a `group ... into` continuation
- **THEN** the build fails with the runtime-identical validation diagnostic (grouping + join has no join lowering), and scalar-`into` joins / left-join after `into` keep the WHY key-rebasing diagnostic while `validate-only` mode passes the same file.

### Requirement: Value placeholders compile via emitted bind (async) or hoisted const (sync)

The system SHALL compile value placeholders in expression position by flavor: `'async'` (default) emits `.bind()` — a bare-identifier placeholder (`${k}`) emits `.bind({ k })`; any other placeholder expression (`${k + 1}`) emits `const __vN = (expr)` (global counter, not per-queryable) followed by `.bind({ __vN })`, leaving the `where` lambda untouched. `'sync'` emits NO `.bind` call: every placeholder hoists to a `const __vN = (expr)` (same global counter) whose evaluation is the snapshot, with the `where` lambda referencing `__vN`. The `allowValuePlaceholders` option is removed; the four structural valid-but-uncompilable cases (pair-carry, `join` after `group ... into` / scalar-`into` / left-join-after-`into`, `where` after `group ... into`, stub divergence) keep their verbose errors.

#### Scenario: Identifier placeholder emits bind (async)

- **WHEN** compiling `` lq`from e in ${entries} where e.stuff > ${k} select e` `` with the default async flavor
- **THEN** the output is `__emit.from(entries).bind({ k }).where((e) => (e.stuff > k)).select((e) => (e))` and returns byte-identical rows on mem and knex.

#### Scenario: Complex placeholder emits global synthetic (async)

- **WHEN** compiling `` lq`from e in ${entries} where e.stuff > ${k + 1} select e` `` with the default async flavor
- **THEN** the output declares one global-counter `const __v0 = (k + 1)` and chains `.bind({ __v0 }).where((e) => (e.stuff > __v0))`; two templates never collide on `__vN`.

#### Scenario: Sync flavor hoists with no bind call

- **WHEN** compiling `` lq`from e in ${entries} where e.stuff > ${k} select e` `` with `flavor: 'sync'`
- **THEN** the output is `(() => { const __vN = (k); return (__emit.from(entries).where((e) => (e.stuff > __vN)).select((e) => (e))); })()` — no `.bind(` anywhere — and returns byte-identical rows on the sync provider, frozen at evaluation time.
