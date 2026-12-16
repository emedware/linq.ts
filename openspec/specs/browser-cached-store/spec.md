# browser-cached-store Specification

## Purpose

Provides browser-local writable tables with durable pending changes, POV isolation, and explicit synchronization and conflict resolution.

## Requirements

### Requirement: Local table execution

The cache SHALL expose ordinary table query and write entry points over whole cached tables. Writes SHALL atomically persist local results and pending identity-based changes without requiring synchronization tokens in verbs or lq.

#### Scenario: Equivalent writes
- **WHEN** verbs, runtime lq, compiled lq, or explicit commands update a cached table
- **THEN** local results and pending changes agree across entry points.

#### Scenario: Local rollback
- **WHEN** a local transaction fails after modifying related tables
- **THEN** all rows and pending changes roll back together.

### Requirement: POV isolation and tab coordination

The cache SHALL partition durable state by endpoint, store, and UI-selected POV. Tabs SHALL share state within a partition and coordinate synchronization. In-flight responses SHALL remain bound to their originating POV.

#### Scenario: Switch during push
- **WHEN** the UI changes POV while a push is in flight
- **THEN** the response updates only its original partition.

#### Scenario: Concurrent tabs
- **WHEN** two tabs insert offline or synchronize the same POV
- **THEN** temporary IDs remain unique and reconciliation does not lose either tab’s edits.

### Requirement: Explicit synchronization and resolution

The cache SHALL expose explicit pull, push, sync, and programmatic conflict resolution. A conflicting pull SHALL keep its candidate cursor and conflicting remote values in RAM and block push until resolution. The durable acknowledged cursor SHALL advance only with completed durable reconciliation.

#### Scenario: Conflicted pull
- **WHEN** a pull observes a remote update to a locally edited identity
- **THEN** the local edit and durable cursor remain, the remote candidate stays in RAM, and application code receives the conflict.

#### Scenario: Reload before resolution
- **WHEN** the browser closes before resolving a candidate pull
- **THEN** pending edits survive and pulling from the durable cursor rediscovers the remote changes.

#### Scenario: Explicit resolution
- **WHEN** application code accepts remote, keeps local, or supplies replacement values
- **THEN** the cache reconciles against the candidate remote state before enabling push, and further remote changes can conflict again.

### Requirement: Concurrent local edits during synchronization

Acknowledging a synchronization attempt SHALL clear only the submitted local changes. Local edits made after submission SHALL remain pending. Candidate remote state SHALL be revalidated against local changes before reconciliation.

#### Scenario: Edit during request
- **WHEN** another tab modifies a submitted record while the server response is pending
- **THEN** the response preserves the newer local edit as pending.

### Requirement: Recovery and local persistence

IndexedDB SHALL durably store cache rows, pending changes, request IDs, schema identity, and acknowledged cursor consistently. Expired cursors and changed schemas SHALL cause complete remote re-download with pending edits preserved for explicit reconciliation.

#### Scenario: Expired cursor
- **WHEN** the server requires a reset
- **THEN** a complete snapshot is downloaded and overlapping pending edits become conflicts.

#### Scenario: Schema change
- **WHEN** a pending field becomes incompatible with a new schema
- **THEN** the pending edit remains available for explicit resolution and the new snapshot is activated only after successful reconciliation.

### Requirement: Durable cache submissions

Before push dispatch, the cached store SHALL atomically journal its exact request, reference cursor, request ID, insertion IDs, and submitted local generations in its IndexedDB database. Recovery SHALL resolve an uncertain submission before advancing its reference or creating a replacement submission for those changes.

#### Scenario: Reload after remote commit
- **WHEN** a browser reloads after the remote push commits but before local acknowledgement
- **THEN** the original submission is recovered and newer local edits remain pending.

### Requirement: Atomic journal reconciliation

Applying a recovered or fresh acknowledgement SHALL reconcile canonical rows, key/reference mappings, remaining pending generations, and cursor in the same native transaction that completes its journal record. Unresolved RAM-only conflict candidates SHALL retain their existing behavior.

#### Scenario: Local acknowledgement interrupted
- **WHEN** the transaction applying a push acknowledgement aborts
- **THEN** the journal and cache remain at their prior consistent state and recovery can safely repeat local reconciliation.

#### Scenario: Reset with uncertain insertion
- **WHEN** cursor expiry or a schema reset occurs while an insertion outcome is unknown
- **THEN** the exact submission and insertion identities survive for explicit reconciliation without blind resubmission.
