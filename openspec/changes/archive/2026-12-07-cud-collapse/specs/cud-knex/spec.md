# Spec Delta

## MODIFIED Requirements

### Requirement: Writable Knex root and owner

The Knex provider SHALL create table roots that expose its owner identity and a table handle. Query roots and derived views SHALL expose the same owner without requiring a write handle. A write executor SHALL reject a target with a different owner before writing.

#### Scenario: Root and view
- **WHEN** a caller creates a table root and derives a filtered or grouped view
- **THEN** the root has a handle, the view has no required handle, and both expose the provider's owner.

#### Scenario: Cross-provider target
- **WHEN** an executor receives a table root owned by another provider
- **THEN** it rejects the command before issuing a write.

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
