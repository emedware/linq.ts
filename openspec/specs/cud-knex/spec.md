# cud-knex Specification

## Purpose

Provides SQL-backed writable roots and CUD execution through Knex while preserving provider ownership, transaction scope, and database-side source-driven merges.

## Requirements

### Requirement: Writable Knex root and owner

The Knex provider SHALL create table roots that expose its owner identity and a table handle. Query roots and derived views SHALL expose the same owner without requiring a write handle. A write executor SHALL reject a target with a different owner before writing.

#### Scenario: Root and view
- **WHEN** a caller creates a table root and derives a filtered or grouped view
- **THEN** the root has a handle, the view has no required handle, and both expose the provider's owner.

#### Scenario: Cross-provider target
- **WHEN** an executor receives a table root owned by another provider
- **THEN** it rejects the command before issuing a write.

### Requirement: SQL command execution

The provider SHALL execute insert, update, delete, and upsert commands. `execute` SHALL return affected count. `executeReturning` SHALL return affected row snapshots, including post-images for insert, update, and upsert and pre-images for delete. It SHALL reject a requested result it cannot produce reliably before mutation.

#### Scenario: Count and rows
- **WHEN** a supported command updates three rows
- **THEN** `execute` returns three and an equivalent `executeReturning` command returns three updated rows.

#### Scenario: Unsupported returning
- **WHEN** the current dialect cannot return the required affected row images
- **THEN** `executeReturning` rejects before changing the table.

### Requirement: Match and patch translation

Partial matches SHALL omit undefined fields, use SQL IS NULL for null, and parameterize defined values. Predicate matches SHALL use the existing Knex query predicate compiler. Object patches SHALL become SQL assignments. Function patches SHALL compute a partial update from each matched current row only when rows can be updated unambiguously within transaction scope.

#### Scenario: Computed update
- **WHEN** a supported command matches `child => child.age > 10` and patches `child => ({ gifts: child.gifts + 1 })`
- **THEN** each matched row is updated once.

#### Scenario: Unidentifiable row
- **WHEN** a function patch requires per-row writes but matching rows cannot be uniquely located
- **THEN** the provider rejects before changing any row.

### Requirement: Cardinality and upsert

The provider SHALL reject update or delete with `expected: 'one'` when zero or multiple rows match before writing. Empty update/delete partial matches SHALL follow `assertWriteAllowed`. Upsert SHALL use the explicit `insert` row on a miss and `patch` on a hit.

#### Scenario: Ambiguous update
- **WHEN** an update with `expected: 'one'` matches multiple rows
- **THEN** it rejects and the table remains unchanged.

#### Scenario: Upsert miss
- **WHEN** no row matches `{ id: 9 }` and the command supplies `insert: { id: 9, name: 'n' }`
- **THEN** that row is inserted and the affected count is one.

### Requirement: Source-driven SQL merge

The provider SHALL run a supported `mergeFrom` from a compatible Knex query plan inside the database, including grouped sources. It SHALL enforce one-to-one matching and reject incompatible owners, untranslatable expressions, unsupported dialects, or unavailable result modes before mutation. It SHALL avoid client-side source materialization for this command.

#### Scenario: Grouped update
- **WHEN** a grouped source supplies one total per key, `whenMatched` assigns that total, and the current dialect supports SQL merge
- **THEN** the database updates matching target rows without transferring source rows to JavaScript.

#### Scenario: Insert and update
- **WHEN** a compatible source provides matched and unmatched rows and both merge actions are supplied
- **THEN** the database updates matched targets and inserts unmatched targets in the same command.

#### Scenario: Unsupported merge source
- **WHEN** the source belongs to an incompatible provider or its match/action expressions cannot be compiled
- **THEN** the command rejects before changing the target.

### Requirement: Knex transactions

`beginTransaction()` SHALL return a transaction sharing the parent executor's owner and using a Knex transaction for its writes. Commit SHALL persist writes, rollback SHALL discard them, and a completed transaction SHALL reject further commands.

#### Scenario: Rollback
- **WHEN** a transaction inserts a row and rolls back
- **THEN** the table retains its prior contents.

### Requirement: Declared SQL transaction targets

The Knex provider SHALL support named callback transactions over table roots via its own `transaction(targets, callback)`. Bound reads and writes SHALL execute on the same transaction connection and retain the parent owner. Scoped sources SHALL support existing compatible database-side merge behavior. Query execution after settlement SHALL reject. Table roots SHALL expose direct methods natively with no `directCrud` composition.

#### Scenario: Read own insert
- **WHEN** a callback inserts a row and queries its bound table
- **THEN** the query observes the inserted row on the transaction connection.

#### Scenario: Cross-table rollback
- **WHEN** a callback writes two tables and throws
- **THEN** both table writes are rolled back.

#### Scenario: Scoped merge source
- **WHEN** a supported SQL merge uses a bound source updated earlier in the callback
- **THEN** its source plan executes within the same transaction and observes that update.

#### Scenario: Direct table roots
- **WHEN** a caller obtains a table root from the store
- **THEN** the root exposes direct methods and can be supplied as a named transaction target.
