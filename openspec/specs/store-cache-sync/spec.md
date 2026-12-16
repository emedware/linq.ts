# store-cache-sync Specification

## Purpose

Defines provider-independent incremental store synchronization with opaque cursors, atomic pushes, identity reconciliation, and explicit conflicts.

## Requirements

### Requirement: Opaque reliable server cursors

Pulls SHALL return complete-table snapshots or incremental rows and deleted keys with an opaque server cursor. Bootstrap, pagination, and incremental reads SHALL avoid missed committed changes. Cursors SHALL be scoped to store, authorization context, and schema generation.

#### Scenario: Concurrent commit
- **WHEN** a transaction begins before a pull boundary and commits after it
- **THEN** its change appears in that pull or a subsequent pull without omission.

#### Scenario: Paginated bootstrap
- **WHEN** remote writes occur during a paginated initial download
- **THEN** completing the snapshot and subsequent incremental pull reconstructs the committed state without gaps.

### Requirement: Whole-batch conditional push

Push SHALL submit pending identity-based changes with one reference cursor for the store. A conflicting operation SHALL refuse the entire batch with zero mutations. Conflict detection and accepted mutations SHALL share an atomic boundary. Responses SHALL return pre-push remote changes and successful affected counts, canonical accepted rows, identity mappings, and a safe next cursor.

#### Scenario: One conflicting record
- **WHEN** one submitted record changed remotely since the reference cursor
- **THEN** the complete batch is refused and returned remote changes identify the conflicting identity.

#### Scenario: Accepted batch
- **WHEN** all operations pass conditional checks and constraints
- **THEN** all changes commit together, generated values are returned, and the next cursor skips no unrelated concurrent change.

#### Scenario: Execution error
- **WHEN** a constraint fails after an earlier operation in the batch
- **THEN** all business writes and tracking changes roll back.

### Requirement: Idempotent desired state

A stale update whose submitted field values already equal remote values SHALL be accepted as a no-op. Deleting an already absent record SHALL be accepted as a no-op. Equality SHALL follow declared field serialization. No-ops SHALL be reported separately from physically affected counts.

#### Scenario: Lost update response
- **WHEN** a successful update is retried against its old cursor and the desired values still match
- **THEN** it succeeds as a no-op without another revision change.

### Requirement: Offline identities and insert retries

Offline generated numeric identities SHALL use unique negative local IDs. Each insert SHALL retain a stable creationRequestId. Server mappings SHALL be unique within the authenticated synchronization namespace and retained through deletion for the configured retry period. Primary and declared foreign keys SHALL be remapped transactionally.

#### Scenario: Lost insert response
- **WHEN** the server committed an insert but its acknowledgement was lost
- **THEN** retrying its creationRequestId returns the same assigned ID without another insert.

#### Scenario: Related offline inserts
- **WHEN** a batch inserts a parent and child using temporary IDs
- **THEN** remote keys and references commit together and local rows, references, and pending metadata are remapped in one transaction.

#### Scenario: Reused request with different content
- **WHEN** a creationRequestId is retried with incompatible creation data
- **THEN** the batch refuses explicitly without creating another record.

### Requirement: Retention and authorization boundaries

The server SHALL configure retention and expose a callable maintenance operation. Expired cursors SHALL require full re-download. Inserts outside the recognized retry window SHALL require explicit reconciliation before retry. Synchronization SHALL apply current authorization and signal a reset when the visible dataset changes outside ordinary tracked row changes.

#### Scenario: Maintenance after long disconnection
- **WHEN** maintenance removes metadata needed by an old cursor
- **THEN** the next request requires a reset rather than interpreting the missing history as no changes.

#### Scenario: Permission change
- **WHEN** a POV loses access to previously cached rows
- **THEN** synchronization removes those rows or requires an authorized complete refresh.
