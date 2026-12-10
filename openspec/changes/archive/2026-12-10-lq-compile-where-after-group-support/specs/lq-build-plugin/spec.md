# Spec Delta

## MODIFIED Requirements

### Requirement: Compile emission slice

Compile emission SHALL cover `select … into` continuations, `join` after a
`select … into` continuation (inner join, incl. `join ... into g` groupJoin
fused at the terminal `select`, via the object-projection chain so the
`into`-alias keys address the projected rows on every provider), `where`
after a `group ... into` continuation (key-only `where` pushes down to a
pre-group `.where()`; aggregate `where` filters grouped rows via the HAVING
stage with full parity), value placeholders in expression position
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

#### Scenario: Aggregate where after group into filters groups with parity
- **WHEN** compiling `` lq`from u in ${users} group u by u.deptId into g where g.count() > 1 select { dept: g.key, n: g.count() }` ``
- **THEN** the emitted calls return byte-identical rows to the runtime tag on both providers.
