# sync-read-entry Specification

## Purpose

Read-by-default lq-sync sugar: query roots plus the `DirectQueryable` read core ship with no
in-memory CUD machinery in the graph. One additive import restores writes; nothing else changes.

## Requirements

### Requirement: Default sync edge excludes CUD machinery

The default `@linq.ts/core/sync` entry SHALL expose table shells with a throwing write edge.
`from` over Array/Set yields a live `SyncMemTableShell` (reads delegate to the live
collection, all CUD verbs present on the type); any other non-string iterable yields a
read-only `DirectQueryable` view. Without the opt-in, the shell's `doExecute` throws the
`mem-cud` opt-in error (`Sync CUD is not installed: add import '@linq.ts/core/mem-cud' ...`) —
writes fail loudly, never silently. Bundling the default entry SHALL NOT pull the in-memory
CUD dispatch, planners, appliers, write-only queryables, or emit-write helpers (enumerated
per-module in the scenarios).

#### Scenario: Default bundle carries no CUD markers

- **WHEN** the fixture builds without the opt-in import
- **THEN** the output contains none of `runDirectSync`, `runDirect`, `arrayDirectHandlers`,
  `setDirectHandlers`, `planMerge`, `planDeleteFrom`, `applyArrayMerge`,
  `applyArrayDeleteFrom`, `applySetMerge`, `applySetDeleteFrom`, `materializeMergeSourceSync`,
  `assertSingle`, `SyncWriteOnlyQueryable`, `writeOptionsSync`, `constructLqEmitWriteSync`,
  `assertLqWriteTarget`, `readLqEmitSource`, and stays under the (lowered) raw+gzip ceilings in
  `scripts/report-sizes.mjs`.

#### Scenario: Additive opt-in restores full CUD

- **WHEN** any app file adds `import '@linq.ts/core/mem-cud'` (the existing insert fixture does)
- **THEN** write verbs, `SyncMemTable`/`SyncMemStore`, `SyncWriteOnlyQueryable`, and the
  emit-write path work exactly as today, and the `+mem-cud` variant stays under the recorded
  full-sync ceilings; all existing `bundle.test.mjs` assertions hold.

#### Scenario: Missing opt-in fails loudly

- **WHEN** a write verb or write template executes without the opt-in import
- **THEN** it throws the `mem-cud` opt-in error (`Sync CUD is not installed: ...`, never
  silent misbehavior or partial writes).

### Requirement: Read surface parity

The default entry SHALL expose the full `SyncQueryable` read surface with identical behavior:
`from` over any non-string iterable (scalar sets included, no `fromScalar`), all read
combinators/terminals, and the same error diagnostics for unreadable sources.

#### Scenario: Read queries behave identically

- **WHEN** the fixture runs `from`/`where`/`orderby`/`select`/`toArray` over sets
- **THEN** results equal the pre-split build, and `isTable`/marker-guard diagnostics match.

### Requirement: Sugar auto-injects the opt-in

Compiling a write template (`insert`/`update`/`delete`) SHALL auto-splice
`import '@linq.ts/core/mem-cud'` into the emitted module (same precedent as the `__from`/
`__lqEmit` splices), so sugar users never write the import by hand.

#### Scenario: Write template pulls mem-cud automatically

- **WHEN** `lq\`insert ...\`` compiles under the default flavor
- **THEN** the emitted output contains the `mem-cud` side-effect import and the bundle keeps
  the full-sync behavior.

### Requirement: `fromScalar` removed

`fromScalar` SHALL be deleted from `mem-sync.ts` and all barrels (`sync`/`mem`/index); call
sites (fixture `main.ts`) switch to `from`, which already owns the scalar branch via
`scalarCollectionKind`.

#### Scenario: No fromScalar references remain

- **WHEN** grepping the repo for `fromScalar`
- **THEN** zero hits outside changelog/archive history.
