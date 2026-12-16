# Spec Delta

## ADDED Requirements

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
