# memory-feature-plugins Specification

## Purpose

Allows applications to enable in-memory query and mutation capabilities through explicit feature plugins, with a single side-effect-only umbrella for the complete memory engine.

## Requirements

### Requirement: Explicit memory feature imports
The system SHALL provide side-effect plugin subpaths `mem-order`, `mem-set`, `mem-group`, `mem-join`, `mem-aggregate`, `mem-sequence`, `mem-insert`, `mem-update`, `mem-delete`, `mem-merge`, and `mem-transaction` under `@linq.ts/core`. Query factories and store values SHALL remain at their normal API entries. Feature imports SHALL govern both sync and async memory execution without changing provider-native capabilities.

#### Scenario: Enable a narrow memory application
- **WHEN** an application imports its normal query API plus `@linq.ts/core/mem-order` and `@linq.ts/core/mem-insert`
- **THEN** memory ordering and inserts work in both query flavors, while unrelated optional memory features remain disabled

### Requirement: Complete memory umbrella
`@linq.ts/core/mem` SHALL be a side-effect-only module with no public value exports, enabling every memory feature, including transactions, through one bare import. It SHALL NOT enable the separate cross-provider `join-across` runner. The public `mem-cud` subpath SHALL be removed without a compatibility alias.

#### Scenario: Full memory import
- **WHEN** an application adds `import '@linq.ts/core/mem'`
- **THEN** all in-memory read and write operations and memory transactions are enabled without importing API values from that subpath

#### Scenario: Cross-provider joins stay explicit
- **WHEN** only the `mem` umbrella is imported and a join requires cross-provider execution
- **THEN** the existing diagnostic still requests `@linq.ts/core/join-across`

### Requirement: Actionable missing-feature errors
Invoking a disabled optional memory operation SHALL report the operation and the exact plugin import that enables it. A disabled read operation SHALL fail at composition or terminal invocation before reading its source; a disabled write SHALL fail before changing its target. Deferred command construction SHALL remain non-executing, with the feature guard enforced no later than execution.

#### Scenario: Ordering is absent
- **WHEN** `.orderBy(...)` is called without `mem-order` or `mem`
- **THEN** it throws an error naming `orderBy` and `import '@linq.ts/core/mem-order'` before enumerating the source

#### Scenario: Update is absent from an insert-only app
- **WHEN** a caller executes an update after importing only `mem-insert`
- **THEN** it receives an error naming `mem-update` and the target remains unchanged

### Requirement: Additive idempotent installation
Plugin installation SHALL be idempotent and order-independent across different feature imports. It SHALL enable previously constructed memory roots and queryables, preserve their identity and provenance, and never implicitly enable unrelated public feature families.

#### Scenario: Install after constructing a root
- **WHEN** a root is constructed before plugin installation and the installer is then evaluated before using an optional operation
- **THEN** that operation works on the same root after installation

#### Scenario: Overlapping imports
- **WHEN** feature modules and the umbrella are evaluated in either order
- **THEN** behavior is identical, with no duplicate execution or overwritten registrations

### Requirement: Feature semantics remain consistent
Enabled operations SHALL preserve existing results, deferred and one-shot execution behavior, binding snapshots, cardinality guards, returning snapshots, mutation atomicity, scalar/object eligibility, transaction settlement, and sync versus async return types. Installation SHALL NOT cause an operation to run.

#### Scenario: Same insert through either import path
- **WHEN** equivalent deferred insert commands run with only `mem-insert` enabled or with the `mem` umbrella enabled
- **THEN** affected counts, snapshots, mutation, and single-execution behavior match in each execution flavor

### Requirement: Published feature isolation
Packed ESM and CJS packages SHALL retain explicitly imported plugin installation under supported bundlers. A base or narrow-plugin bundle SHALL exclude implementations of disabled optional families; shared helpers SHALL NOT enable those families. Feature imports SHALL use static dependencies without runtime module loading.

#### Scenario: Insert-only packed application
- **WHEN** an application imports `core/sync` and only `mem-insert` from packed packages and bundles with production tree shaking
- **THEN** inserts execute and the output excludes update/delete/merge planners, optional read implementations, and the async memory stack
