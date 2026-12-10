# Spec Delta

## MODIFIED Requirements

### Requirement: Compile mode with verbose errors (never silent)

The system SHALL offer an opt-in `compile` mode emitting the equivalent
`from(…).where(u => …).select(u => …)` call sequence with sourcemaps; anything
not statically analyzable SHALL throw a verbose build error — never kept as a
runtime `lq` tag as-is. Invalid shapes report the runtime-identical validation
diagnostic; valid-but-uncompilable shapes (pair-carry second-`from` with later
outer use, `join` after `group ... into` (scalar-`into` joins and left-join
after any `into` stay rejected), `orderby` after any `into` continuation, stub
re-run divergence) report WHY they don't compile with a fix hint.

#### Scenario: Compiled output parity
- **WHEN** compiling `` lq`from u in ${users} where u.age > 25 select u.name` ``
- **THEN** the emitted calls return byte-identical rows to the runtime tag on both
  providers.

#### Scenario: Compiled continuation parity
- **WHEN** compiling `` lq`from u in ${users} where u.age > 20 select u.age into a where a > 30 select a` ``
- **THEN** the emitted calls return byte-identical rows to the runtime tag on both
  providers.

#### Scenario: Uncompilable shape throws WHY
- **WHEN** compiling a valid-but-uncompilable shape (e.g. `orderby` after `group ... into`)
- **THEN** the build fails with a diagnostic naming the reason and the fix
  (project with `select` first), and `validate-only` mode passes the same file.

### Requirement: Compile emission slice

Compile emission SHALL cover `select … into` continuations, `join` after a
`select … into` continuation (inner join, incl. `join ... into g` groupJoin
fused at the terminal `select`, via the object-projection chain so the
`into`-alias keys address the projected rows on every provider), `where`
after a `group ... into` continuation lowered positionally (key-only `where`
pushes down to a pre-group `.where()` on the key expression; any other `where`
emits a post-group `.where()` on the grouped-row scope that each provider
accepts or rejects explicitly), value placeholders in expression position
(emitted `.bind()` on async, hoisted `const` snapshots on sync), longer `from`
chains as `selectMany` continuations, collision-renamed `let` bindings, and
double `orderby` with replace semantics; shapes outside the supported slice
throw a verbose compile error.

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

#### Scenario: Key-only where after group into pushes down with parity
- **WHEN** compiling `` lq`from u in ${users} group u by u.deptId into g where g.key > 1 select { dept: g.key, n: g.count() }` ``
- **THEN** the emitted calls filter the pre-group rows on the key expression and return byte-identical rows to the runtime tag on both providers.

#### Scenario: Aggregate where after group into emits the post-group position
- **WHEN** compiling `` lq`from u in ${users} group u by u.deptId into g where g.count() > 1 select { dept: g.key, n: g.count() }` ``
- **THEN** the emitted chain filters the grouped rows; `mem` returns the runtime-identical rows and `knex` fails loudly with its named unsupported-position diagnostic (never silent divergence), while `validate-only` mode passes the same file.
