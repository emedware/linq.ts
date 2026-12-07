# cud-array Specification

## Purpose

Provides in-memory queries and writes over arrays and sets, with staged transactions for object entries. A provider-agnostic engine (see `./direct` entry) exposes the same writes as direct root methods through userland composition — the provider itself ships no engine.

## Requirements

### Requirement: Direct write mixin

`from()` roots SHALL expose `DirectWrites<Entry>` (`insert` / `update` / `delete` / `upsert` / `mergeFrom`, each with a `*Get` variant) as native class members, delegating to the owning store's `execute` / `executeReturning` with the root as target. Derived views SHALL be returned without verbs. Providers SHALL implement this via `ATable`, not via `overProto` views or binding tokens.

#### Scenario: Direct methods delegate
- **WHEN** calling `table.update(match, patch)` on a table root
- **THEN** the owning store receives `execute(target, { kind: 'update', match, patch })` with the same target identity.

#### Scenario: Read-only roots stay plain
- **WHEN** `from()` returns a derived view
- **THEN** the view exposes no `DirectWrites` methods (`'update' in view` is false).

### Requirement: Writable memory root

The memory provider SHALL expose `MemTable<Entry>` as a root implementing `WriteTarget<Entry, MemHandle>` with `owner` equal to its `AExecutor<MemHandle>` executor and a handle to the live backing `Entry[] | Set<Entry>`. Derived queries SHALL be ordinary `QuerySource` values. `MemTable` SHALL inherit query behavior from `MemQuerySource`.

#### Scenario: Ownership
- **WHEN** an executor receives a target owned by another memory executor
- **THEN** `AExecutor` rejects the command before changing either backing collection.

#### Scenario: Set backing store
- **WHEN** a writable root wraps a `Set<Entry>` and receives insert, update, and delete commands
- **THEN** the same Set reflects those writes and ordinary queries enumerate its current rows.

### Requirement: Memory command execution

`MemStore` SHALL implement `QueryProvider` and expose `beginTransaction`/`beginScopedTransaction`. It SHALL allow querying primitive entries through `from()` and creating writable roots for object entries through the `from()` object-collection overload. The provider SHALL execute `insert`, `update`, `delete`, and `upsert` commands through `doExecute`. `execute` SHALL return the affected count. `executeReturning` SHALL return independent row snapshots. Insert and update return resulting rows; delete returns removed rows.

#### Scenario: Update from current value
- **WHEN** `match` is `child => child.age > 10` and `patch` is `child => ({ gifts: child.gifts + 1 })`
- **THEN** each matching child's gifts increase once and `executeReturning` returns the updated snapshots.

#### Scenario: Upsert miss
- **WHEN** no row matches `{ id: 9 }` and the command supplies `insert: { id: 9, name: 'n' }`
- **THEN** the supplied insert row is appended and the affected count is one.

### Requirement: Match and cardinality semantics

Partial matches SHALL ignore undefined fields, match null values, and compare other fields using the provider's existing equality semantics. Predicate matches SHALL run per row. `assertWriteAllowed` SHALL reject update or delete partial matches with no defined fields unless `allowFullTable` is true. `expected: 'one'` SHALL reject zero or multiple matches before any mutation.
Predicate and patch callbacks SHALL receive row snapshots so mutation of a callback argument cannot change stored rows.

#### Scenario: Ambiguous update
- **WHEN** an update with `expected: 'one'` matches three rows
- **THEN** it rejects and the backing collection is unchanged.

### Requirement: Memory transactions

`beginTransaction()` SHALL return a `Transaction` whose `owner` equals the parent executor's owner. Writes SHALL be staged until commit and discarded on rollback for both array and set backing stores. The memory transaction SHALL provide `query(target)` over its staged view. A completed transaction SHALL reject further queries and writes.

#### Scenario: Rollback
- **WHEN** a transaction inserts a row and rolls back
- **THEN** the backing collection retains its prior contents.

#### Scenario: Read staged rows
- **WHEN** a transaction inserts a row and queries the target before commit
- **THEN** `transaction.query(target)` includes that row while queries on the original target retain the committed view.

### Requirement: Source-driven merge command

The CUD contract SHALL accept a `mergeFrom` command with a query source, a target-to-source match, and at least one of `whenMatched` or `whenNotMatched`. The action functions SHALL be typed to their respective target and source entries.

#### Scenario: Update only
- **WHEN** only `whenMatched` is supplied and a source row matches one target row
- **THEN** the target is patched and unmatched source rows are ignored.

#### Scenario: Insert only
- **WHEN** only `whenNotMatched` is supplied
- **THEN** unmatched source rows are inserted and matched source rows are ignored.

#### Scenario: Both actions
- **WHEN** both actions are supplied
- **THEN** matched rows are patched and unmatched source rows are inserted.

### Requirement: Match cardinality and atomicity

A merge SHALL reject a source row matching multiple targets or a target row matching multiple source rows before changing the target. Failure while reading, matching, or computing actions SHALL leave a memory target unchanged.

#### Scenario: Duplicate matches
- **WHEN** two source rows match the same target row
- **THEN** the command rejects without changing the target.

#### Scenario: Action throws
- **WHEN** an action throws after another action has been computed
- **THEN** a memory target retains its prior contents.

### Requirement: Merge results and transactions

`execute` SHALL return the number of updated plus inserted rows. `executeReturning` SHALL return independent post-write snapshots of those rows. A memory transaction SHALL stage merge changes and expose them through its staged query view until commit or rollback.

#### Scenario: Returning changed rows
- **WHEN** one source row updates a target and another inserts a target
- **THEN** `execute` reports two and `executeReturning` on an equivalent command returns both resulting rows.

#### Scenario: Merge inside a transaction
- **WHEN** a merge runs in a memory transaction and the transaction rolls back
- **THEN** the backing collection retains its prior contents.

### Requirement: Source query evaluation

The memory provider SHALL inspect the source owner and evaluate an enumerable merge source once before mutating the target. A source query reading the same target SHALL observe the target's pre-merge state.

#### Scenario: Self-source
- **WHEN** a merge source queries its target
- **THEN** matches and actions use a stable pre-merge source result.

### Requirement: Query source owner

Every query source SHALL expose an owner identity. Derived views SHALL retain the owner of the provider executing their query, including views without a writable handle. Only writable targets SHALL require a write handle.

#### Scenario: Derived view
- **WHEN** a provider creates a query root and the caller filters, projects, or groups it
- **THEN** each derived query source exposes that provider's owner and can exist without a write handle.

#### Scenario: Writable root
- **WHEN** a provider creates a writable root
- **THEN** it exposes the same owner identity used by its queries and also exposes a write handle.

### Requirement: Source compatibility at execution

A provider executing a source-driven write SHALL inspect the source query's owner before execution. It SHALL accept a source it can execute or materialize and reject an unsupported source before changing the target.

#### Scenario: Memory merge from another provider
- **WHEN** a memory merge receives a query source owned by another provider and that query can be enumerated
- **THEN** the memory provider materializes the source once and applies the merge.

#### Scenario: Unsupported source
- **WHEN** a provider cannot execute or materialize a source query for a merge
- **THEN** it rejects the command before changing the target.

### Requirement: Declared memory transaction targets

The memory provider SHALL support named callback transactions over its writable array and Set roots. Bound reads SHALL observe staged writes while the original collections retain committed data until commit. Aliases of the same handle SHALL share staged state. Scoped query execution SHALL reject after settlement, including queries derived before settlement.

#### Scenario: Mixed collections roll back
- **WHEN** a callback updates an array root and a Set root then rejects
- **THEN** both original collections retain their prior contents.

#### Scenario: Aliased target
- **WHEN** two declared names reference the same backing collection and one receives an insert
- **THEN** queries through either bound name observe the inserted row once.

#### Scenario: Deferred read after completion
- **WHEN** a staged query is derived before commit and materialized after commit
- **THEN** its execution rejects.
