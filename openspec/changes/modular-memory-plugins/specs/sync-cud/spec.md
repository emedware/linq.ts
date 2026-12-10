## MODIFIED Requirements

### Requirement: Sync writable roots in core/sync

`packages/core/src/sync.ts` SHALL expose writable `from()` overloads: an object-collection `MemHandle` (`Entry[] | Set<Entry>`) yields a sync table shell with declared verbs, while any other non-string iterable yields a read-only `SyncQueryable`. Execution SHALL require the operation-specific memory plugin or `mem`; missing support SHALL fail before mutation. Scalar Array/Set roots SHALL retain the current scalar-table eligibility rules.

#### Scenario: Sync table from array
- **WHEN** calling sync `from(rows)` with an object array and `table.update({ id: 1 }, { age: 2 })` after enabling `mem-update` or `mem`
- **THEN** it returns the affected count synchronously and the live array reflects the patch with no promise involved.

#### Scenario: Read-only roots stay read-only
- **WHEN** calling sync `from()` with a non-Array/Set iterable
- **THEN** the result remains a read-only queryable, and scalar Array/Set writes continue to follow existing eligibility and operation restrictions

### Requirement: Sync entry resolves sync-only runners

The system SHALL provide a sync-only query API whose base and enabled feature bundles exclude the async memory stack. Plugin installers SHALL share flavor-neutral operator and mutation logic; imports SHALL NOT force unused async memory adapters into sync bundles. `mem-cud` SHALL not be a public entry.

#### Scenario: No async imports from sync entry
- **WHEN** the sync-only API and narrow write plugins or the full `mem` plugin are bundled for the fixture
- **THEN** synchronous roots and enabled operations work without retained async memory store, table, transaction, bound-table, or async queryable classes

#### Scenario: Public sync API unchanged
- **WHEN** consumers import `from`, `SyncMemStore`, `SyncMemTable`, and `SyncQueryable` from the normal sync API and enable the required plugins
- **THEN** synchronous terminals, object/scalar eligibility, returning snapshots, and async-source rejection before mutation retain their current semantics, with no `fromScalar` or public `mem-cud` import required

