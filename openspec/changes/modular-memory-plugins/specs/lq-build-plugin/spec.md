## ADDED Requirements

### Requirement: Granular memory plugin imports
Compile mode SHALL derive memory feature requirements from lowered operations and inject deduplicated static bare imports of the corresponding `@linq.ts/core/mem-*` modules. It SHALL NOT import `mem` or `mem-cud` implicitly. Requirements SHALL include helper-generated operations and all templates in the source module, without changing expression evaluation order, source maps, or provider-native execution.

#### Scenario: Ordering-only compiled read
- **WHEN** a basic template with `orderby` compiles in either flavor
- **THEN** it imports `mem-order` once and no unrelated optional memory family

#### Scenario: Ordered insert source
- **WHEN** an insert template contains an ordered source query
- **THEN** it enables `mem-insert` and `mem-order`, without enabling update, delete, merge, or the umbrella

#### Scenario: Multiple templates and existing imports
- **WHEN** a source file contains multiple templates and an existing bare feature import
- **THEN** the output includes each required plugin at most once and preserves every template's placeholder evaluation and output mapping

#### Scenario: Helper-generated features
- **WHEN** lowering a supported template adds grouping, local joins, set operations, aggregation, or optional sequence operations
- **THEN** its plugin requirements include the families of those generated operations, even when their method names do not appear in the original template

#### Scenario: Basic read needs no optional plugin
- **WHEN** a template lowers entirely to base `from`, filtering, projection, and ordinary materialization
- **THEN** compilation adds no optional memory feature imports

### Requirement: Emit helpers do not enable unrelated memory features
Runtime-neutral compiled emit helpers SHALL retain only the command lifecycle and feature dispatch needed for their emitted operation. Importing an insert helper SHALL NOT enable other writes or optional read families. Runtime LQ and handwritten fluent calls SHALL use the same installed memory capabilities and diagnostics, without runtime auto-loading.

#### Scenario: Insert helper bundle stays narrow
- **WHEN** a compiled insert is bundled from packed packages with its generated plugin imports
- **THEN** it preserves deferred single execution and returning behavior while excluding update/delete/merge implementations and parser dependencies

#### Scenario: Runtime tag uses explicit capabilities
- **WHEN** a runtime-tag memory query invokes an optional operation without its plugin
- **THEN** it reports the same actionable missing-plugin error as the equivalent fluent operation
