# sync-cud Specification

## Purpose

Provides synchronous in-memory CUD over the generic Async parameter so sync-only consumers can insert, update, delete, upsert, and merge without promises, reusing the exact matching, patch, clone, and guard logic of the async path.

## Requirements

### Requirement: Sync CUD via generic Async parameter

The system SHALL parameterize CUD execution over `Async extends boolean` following the `QueryableShape<Entry, Async, Self>` precedent, so `Async=true` preserves the existing `Promise` behavior and `Async=false` returns plain values with zero behavioral drift in matching, cardinality, or snapshot semantics.

#### Scenario: Same logic both flavors
- **WHEN** an update with a partial match and function patch runs in sync and async flavors
- **THEN** both match the same rows, apply the same defined-patch rule, and return equal affected snapshots (one plain, one promised).

#### Scenario: No duplicated runners
- **WHEN** reviewing the sync implementation
- **THEN** no `Sync*` copy of `matchesPartial`, `definedPatch`, `resolvePatch`, `cloneRow`, `planMerge`, `planDeleteFrom`, `assertWriteAllowed`, or count/rows mode logic exists; sync is a generic instantiation of the shared path.

### Requirement: Sync writable roots in core/sync

`packages/core/src/sync.ts` SHALL expose writable `from()` overloads: an object-collection `MemHandle` (`Entry[] | Set<Entry>`) yields a sync table with sync verbs, while any other non-string iterable yields a read-only `SyncQueryable`.

#### Scenario: Sync table from array
- **WHEN** calling sync `from(rows)` with an object array and `table.update({ id: 1 }, { age: 2 })`
- **THEN** it returns the affected count synchronously and the live array reflects the patch with no promise involved.

#### Scenario: Read-only roots stay read-only
- **WHEN** calling sync `from()` with primitives or a non-object iterable
- **THEN** the result exposes no write verbs (verb access throws at run time).

### Requirement: Sync write-only queryables

Sync write commands SHALL return a sync write-only queryable implementing the `SyncQueryable` surface: predicate-less `count()` and `toArray()` trigger execution synchronously, `count` serves rows-mode length, `count`-then-`toArray` rejects, and all other members throw unsupported without executing. Sync sources SHALL NOT be thenable.

#### Scenario: Sync rows then count
- **WHEN** `toArray()` starts a sync command returning two rows and `count()` follows
- **THEN** both share one execution and `count()` returns two with no promise.

#### Scenario: Sync count then rows
- **WHEN** `count()` starts a sync command and `toArray()` follows
- **THEN** `toArray()` throws a result-mode error and no second execution occurs.

### Requirement: Sync source-driven materialization

Sync `mergeFrom`/`deleteFrom` SHALL materialize their source synchronously via `SyncQueryable.toArray()` or iterable spread, rejecting async `Queryable` inputs before mutation with the same ownership/readability checks as async.

#### Scenario: Async source rejected synchronously
- **WHEN** a sync merge receives an async `Queryable`
- **THEN** it throws before changing the target.

### Requirement: Sync entry resolves sync-only runners

The system SHALL provide a sync-only core import path such that bundling it pulls the sync runners and roots without the async stack.

#### Scenario: No async imports from sync entry

- **WHEN** the sync-only entry is bundled for the fixture
- **THEN** the output contains `SyncMemStore`, `SyncMemTable`, `DirectQueryable` (or its lean successor), and the sync direct runners, and contains none of `AStore`, `ATable`, `MemQueryable`, `MemStore`, `MemTable`, `MemTransaction`, `BoundTable`, `runTransaction`.

#### Scenario: Public sync API unchanged

- **WHEN** existing sync consumers import `from`, `fromScalar`, `SyncMemStore`, `SyncMemTable`, `SyncQueryable`
- **THEN** signatures and sync semantics (writable object/scalar tables, read-only otherwise, sync terminals, async-source rejection before mutation) are unchanged.
