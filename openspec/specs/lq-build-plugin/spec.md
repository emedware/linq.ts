# lq-build-plugin Specification

## Purpose

The unplugin build plugin validates `lq` templates at build time and optionally
compiles them to equivalent method calls, reusing the `lq` parser as the single
grammar source.

## Requirements

### Requirement: Validate-only mode

The system SHALL scan for `` lq`…` `` templates, parse each with the `lq` parser,
and fail the build with the same clause-index diagnostics the runtime tag throws.

#### Scenario: Typo fails the build
- **WHEN** building a file containing `` lq`from u in ${users} where x > 0 select u` ``
- **THEN** the build fails naming clause 2 and the unknown range variable `x`.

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
emits the `groupBy` HAVING predicate with full parity), value placeholders in expression position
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

### Requirement: Invalid shapes fail the build

Invalid shapes (missing terminal `select`, duplicate output keys, unresolvable
receivers, write shapes outside the head/filter/object-select grammar) SHALL
fail the build with the runtime-identical diagnostic — in both `validate-only`
and `compile` modes.

#### Scenario: Invalid shape diagnostics
- **WHEN** compiling a template with no terminal `select`, duplicate output keys, or a write shape outside the head/filter/object-select grammar
- **THEN** the build fails with the same clause-index diagnostic the runtime tag throws.

### Requirement: CUD runtime and compile parity

Build validation SHALL recognize the shared CUD grammar and diagnostics. Compile mode SHALL construct the same deferred write-only queryable with equivalent target/source guards and lifecycle behavior as runtime mode. Unsupported compile shapes SHALL throw the verbose compile error without executing writes during compilation or construction. Source expressions SHALL be evaluated once when constructing the operation.

#### Scenario: Compiled increment
- **WHEN** a computed update template is compiled and its result is consumed twice
- **THEN** it applies one update and returns the same results/errors as the runtime tag.

#### Scenario: Invalid source in compiled query
- **WHEN** a compiled read query receives a dynamically supplied write-only queryable
- **THEN** it rejects through the same runtime guard before consuming that source.

#### Scenario: Bind source expression once
- **WHEN** a target placeholder expression counts its evaluations
- **THEN** compiled and runtime construction each evaluate it once without executing the command.

### Requirement: Sync read emission uses injected sync from

Compiled sync read templates SHALL wrap the base through the injected sync
`__from` helper, and async templates through the bare `from` reference.
Both roots are idempotent — plain iterables become roots, existing
queryables pass through with no double-wrap.

#### Scenario: Plain iterable read source compiles

- **WHEN** compiling `` lq`from n in ${plainIterable} orderby n select n` `` for a sync bundle
- **THEN** the emitted code calls the injected sync `__from` unconditionally (no `ReferenceError`), returns the same rows as the runtime tag, and the bundle imports `from` only from the sync entry.

#### Scenario: Queryable base passes through

- **WHEN** compiling `` lq`from u in ${users} select u` `` where `${users}` is already a queryable
- **THEN** the emitted `__from(${users})` / `from(${users})` returns the same pipeline (no double-wrap), with byte-identical rows to the runtime tag.

### Requirement: Sync write emission targets sync helper

Compiled sync write templates SHALL call the sync emit helper constructing the sync write-only shape.

#### Scenario: Sync insert emits sync helper

- **WHEN** compiling `` lq`insert in ${targets} from e in ${source} where e % 2 === 0 select e` `` for a sync bundle
- **THEN** the emitted call targets `constructLqEmitWriteSync` (sync dispatch), evaluates each referenced placeholder once at construction, keeps guards at execution, and matches runtime write results and diagnostics.

### Requirement: Parser-free compiled write emission

The system SHALL emit analyzable write templates as direct CUD-verb calls over the carried placeholder bindings (same single-evaluation and fragment-splicing discipline as read emission `emitMethodCalls`), importing nothing from `@linq.ts/lq` at runtime. The helper the emission references (if any) SHALL live in a runtime-neutral module importing neither `acorn` nor `./parser`/`./desugar`, enforced by the import-boundary test.

#### Scenario: Compiled write is parser-free
- **WHEN** compiling `` lq`insert in ${t} from s in ${src} where s.active select { id: s.id }` `` against `core/sync` roots and bundling with no `@linq.ts/lq` runtime import
- **THEN** the output contains no `constructLqWrite`, `desugar`, `unknown range variable`, or `acorn` markers, and executes the same insert as the runtime tag.

### Requirement: Single-evaluation and no silent fallback

Compiled write emission SHALL evaluate each referenced placeholder expression exactly once at construction and SHALL throw the verbose compile error for shapes outside the supported slice, never half-compiling.

#### Scenario: Uncompilable write throws
- **WHEN** a write template is valid but not statically analyzable in compile mode
- **THEN** the build fails with the verbose diagnostic.

### Requirement: Granular memory plugin imports
With `flavor: 'sync'`, compile mode SHALL derive required memory features from lowered operations and inject deduplicated static bare imports of their `@linq.ts/core/mem-*` modules, including helper-generated operations across all templates. It SHALL NOT import `mem` or `mem-cud` implicitly or change expression evaluation order or source maps. Async compilation SHALL inject no memory plugins and SHALL preserve application-written imports.

#### Scenario: Ordering-only compiled read
- **WHEN** a basic template with `orderby` compiles with `flavor: 'sync'`
- **THEN** it imports `mem-order` once and no unrelated optional memory family

#### Scenario: Ordered insert source
- **WHEN** an insert template contains an ordered source query and compiles with `flavor: 'sync'`
- **THEN** it enables `mem-insert` and `mem-order`, without enabling update, delete, merge, or the umbrella

#### Scenario: Multiple templates and existing imports
- **WHEN** a source file compiled with `flavor: 'sync'` contains multiple templates and an existing bare feature import
- **THEN** the output includes each required plugin at most once and preserves every template's placeholder evaluation and output mapping

#### Scenario: Helper-generated features
- **WHEN** sync lowering of a supported template adds grouping, local joins, set operations, aggregation, or optional sequence operations
- **THEN** its plugin requirements include the families of those generated operations, even when their method names do not appear in the original template

#### Scenario: Basic read needs no optional plugin
- **WHEN** a template lowers entirely to base `from`, filtering, projection, and ordinary materialization
- **THEN** compilation adds no optional memory feature imports

### Requirement: Async compilation remains provider-neutral
Async compilation, including the default flavor, SHALL NOT infer a memory provider from a template's operations or automatically import memory plugins. Async memory applications SHALL enable their capabilities explicitly. Provider-native operations SHALL require no memory plugin, and async emit helpers SHALL NOT install one indirectly.

#### Scenario: Async Knex insert
- **WHEN** an insert template targeting a Knex table compiles with the default or explicit async flavor
- **THEN** the compiler adds no `mem-*` or full `mem` import, its emit-helper graph installs no memory plugin, and the insert uses the native provider

#### Scenario: Async memory insert requires application opt-in
- **WHEN** a compiled async insert targets memory without a user-written memory plugin import
- **THEN** the compiler adds none and execution reports the missing `mem-insert` capability before mutation

#### Scenario: Explicit async memory imports are preserved
- **WHEN** an async memory application explicitly imports `mem-insert` or `mem` and compiles an insert
- **THEN** compilation preserves that import, adds no memory plugins, and execution uses the application's enabled capabilities

### Requirement: Emit helpers do not enable unrelated memory features
Runtime-neutral compiled emit helpers SHALL retain only the command lifecycle and feature dispatch needed for their emitted operation. Importing an insert helper SHALL NOT enable other writes or optional read families. Runtime LQ and handwritten fluent calls SHALL use the same installed memory capabilities and diagnostics, without runtime auto-loading.

#### Scenario: Insert helper bundle stays narrow
- **WHEN** a compiled sync insert is bundled from packed packages with its generated plugin imports
- **THEN** it preserves deferred single execution and returning behavior while excluding update/delete/merge implementations and parser dependencies

#### Scenario: Runtime tag uses explicit capabilities
- **WHEN** a runtime-tag memory query invokes an optional operation without its plugin
- **THEN** it reports the same actionable missing-plugin error as the equivalent fluent operation
