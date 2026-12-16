# Spec Delta

## MODIFIED Requirements

### Requirement: Explicit cache installation

The provider SHALL expose an idempotent callable setup operation for cacheable tables on SQLite, PostgreSQL, MySQL, and MariaDB (InnoDB). It SHALL validate stable keys and references, initialize existing rows, install insert/update/delete tracking, and advertise readiness only after successful installation. Business-table columns SHALL retain their existing schema.

#### Scenario: Existing populated table
- **WHEN** setup accompanies a populated table while writers are active
- **THEN** initialization and trigger activation cover all rows without an untracked write window

#### Scenario: Unsupported backend
- **WHEN** setup targets an unsupported dialect or incompatible identity schema
- **THEN** it rejects explicitly before advertising the table as cacheable

#### Scenario: MySQL setup on populated InnoDB table
- **WHEN** setup runs on MySQL/MariaDB against a populated InnoDB table with a stable primary key
- **THEN** companion metadata covers all existing rows, triggers track subsequent writes from any client, and a second setup is a no-op success

#### Scenario: Non-InnoDB or missing privileges reject
- **WHEN** setup targets a non-transactional engine (e.g. MyISAM) or the connection lacks TRIGGER/CREATE privileges
- **THEN** setup rejects explicitly naming the prerequisite, before advertising cacheability

### Requirement: Transactional companion metadata

Companion entries SHALL retain row keys, server-managed last-change information, deletion state, and creationRequestId where applicable. Triggers SHALL track writes from every database client in the business transaction. Deleted entries SHALL preserve retry mappings until configured expiry.

#### Scenario: External update
- **WHEN** raw SQL changes a business row and commits
- **THEN** incremental synchronization exposes that change

#### Scenario: External rollback
- **WHEN** a transaction changes or deletes rows and rolls back
- **THEN** its companion changes also roll back

#### Scenario: MySQL rollback rolls back tracking
- **WHEN** a MySQL transaction updates a tracked table and rolls back
- **THEN** both the business row and its companion entry are unchanged, and no cursor boundary advances

### Requirement: Server synchronization and maintenance

The provider SHALL implement the store synchronization contract with atomic conflict validation, generated-ID remapping, server cursors, and configurable retention. It SHALL expose a maintenance operation callable by application scheduling code.

#### Scenario: Concurrent ordinary writer
- **WHEN** a raw SQL transaction competes with conditional synchronization
- **THEN** the committed result respects the reference cursor or refuses the batch without lost updates

#### Scenario: Maintenance invocation
- **WHEN** application code invokes maintenance with a configured retention policy
- **THEN** eligible metadata is reclaimed and earlier cursors and retry windows are invalidated consistently

#### Scenario: MySQL conditional push under concurrency
- **WHEN** two connections race a conditional push and a raw update on MySQL/MariaDB
- **THEN** the clock-row lock serializes boundary reads/writes, one side commits atomically or the batch refuses whole with conflict keys and zero partial writes

#### Scenario: MySQL generated keys and FK remap
- **WHEN** an offline parent/child batch with negative temporary IDs is pushed to MySQL
- **THEN** `AUTO_INCREMENT` keys are assigned, references remapped in one transaction, and `creationRequestId` retries return the same IDs without duplicate inserts

## ADDED Requirements

### Requirement: Independent provider entry points

This adapter SHALL conform to the shared provider-entrypoints capability for independent direct-access, synchronization-client, and server import graphs. Concrete public entries SHALL follow its design import-boundary mapping and pass packed runtime, declaration, and browser dependency checks.

#### Scenario: Isolated adapter consumption
- **WHEN** a consumer imports only the supported client, direct-provider, or server entry
- **THEN** its dependency graph contains only that role and permitted shared leaves, as defined by [provider-entrypoints](../../../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md).

### Requirement: Durable execution integration

This change SHALL conform to the durable-client-batches recovery contract for journaled requests, replay capability, and uncertain outcomes. It SHALL preserve exact submitted identities and payloads and reject unsafe replay after expiry. Its design SHALL define the applicable server receipt or client recovery integration.

#### Scenario: Interrupted durable operation
- **WHEN** a browser closes after an operation may have committed but before local acknowledgement
- **THEN** recovery follows [durable-client-batches](../../../add-durable-client-batches/specs/durable-client-batches/spec.md), preserves later edits, and avoids blind duplicate execution.
