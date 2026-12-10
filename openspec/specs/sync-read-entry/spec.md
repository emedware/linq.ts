# sync-read-entry Specification

## Purpose

Read-by-default lq-sync sugar: query roots plus the `DirectQueryable` read core ship with no
in-memory CUD machinery in the graph. One additive import restores writes; nothing else changes.

## Requirements

### Requirement: Default sync edge excludes CUD machinery

The default `@linq.ts/core/sync` entry SHALL expose table shells with a throwing write edge.
`from` over Array/Set yields a live table shell (reads delegate to the live collection, all CUD verbs present on the type); any other non-string iterable yields a read-only queryable view. Without the relevant feature plugin, writes SHALL throw an actionable error naming that plugin before mutation. Bundling the default entry SHALL NOT pull optional in-memory write implementations, planners, appliers, write-only queryables, or emit-write helpers. `mem-cud` SHALL no longer be the public opt-in.

#### Scenario: Default bundle carries no CUD markers
- **WHEN** a basic read fixture builds without write feature imports
- **THEN** its output contains no write runners, merge/deleteFrom planners or appliers, write-only command implementations, or emit-write helpers, and stays under the recorded base raw and gzip ceilings

#### Scenario: Additive opt-in restores full CUD
- **WHEN** any application module adds `import '@linq.ts/core/mem'`
- **THEN** all memory write verbs and deferred emit-write behavior work with their existing result and error semantics, while narrower write imports enable only their own operations

#### Scenario: Missing opt-in fails loudly
- **WHEN** a native write or deferred write command executes without its required plugin
- **THEN** it throws an error naming the operation and exact feature import, never silently succeeding or partially mutating the target

### Requirement: Read surface parity

The default entry SHALL expose the full `SyncQueryable` type surface and accept any non-string iterable, including scalar sets, without `fromScalar`. Base operations SHALL work without optional imports. Optional read families SHALL require their corresponding plugins; when enabled, their behavior and unreadable-source diagnostics SHALL match the existing read semantics.

#### Scenario: Read queries behave identically
- **WHEN** the fixture runs `from`/`where`/`orderby`/`select`/`toArray` over sets with `mem-order` enabled
- **THEN** results equal the pre-split build, and table-marker and unreadable-source guard behavior matches

#### Scenario: Disabled read reports its feature
- **WHEN** ordering is invoked on a sync root without `mem-order` or `mem`
- **THEN** it throws the missing ordering-plugin diagnostic without enumerating the source

### Requirement: Sugar auto-injects the opt-in

Compiling supported LQ templates with `flavor: 'sync'` SHALL inject static imports for only the memory feature families required by emitted operations, including ordering and writes. Compilation SHALL NOT inject `mem-cud` or the full `mem` umbrella. Async compilation SHALL inject no memory plugin; async memory applications SHALL import their own capabilities. Emit helpers SHALL NOT implicitly enable families, and base-only reads SHALL need no feature import.

#### Scenario: Write template pulls mem-cud automatically
- **WHEN** an insert template compiles with `flavor: 'sync'`
- **THEN** its output enables `mem-insert` and any required source-query families without enabling update, delete, or merge implementations

#### Scenario: Ordered read imports only ordering
- **WHEN** an otherwise basic read template containing `orderby` compiles with `flavor: 'sync'`
- **THEN** its output imports `mem-order` without enabling optional sets, grouping, joins, aggregates, or writes

### Requirement: `fromScalar` removed

`fromScalar` SHALL be deleted from `mem-sync.ts` and all barrels (`sync`/`mem`/index); call
sites (fixture `main.ts`) switch to `from`, which already owns the scalar branch via
`scalarCollectionKind`.

#### Scenario: No fromScalar references remain

- **WHEN** grepping the repo for `fromScalar`
- **THEN** zero hits outside changelog/archive history.
