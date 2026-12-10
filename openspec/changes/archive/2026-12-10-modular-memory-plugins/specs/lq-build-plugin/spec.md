## ADDED Requirements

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
