# Spec Delta

## ADDED Requirements

### Requirement: Observable sync status

The cache SHALL expose current sync status — at minimum pending-change count, last sync outcome or error, conflict-pending state, and reset-required state — and SHALL notify subscribers when status changes, so applications can render sync UI without polling. Status reads SHALL reflect durable IndexedDB state after reload, not only in-RAM state.

#### Scenario: Status after local write
- **WHEN** a local write creates pending changes
- **THEN** status reports a non-zero pending count and subscribers are notified

#### Scenario: Conflict-pending status
- **WHEN** a pull produces unresolved conflicts
- **THEN** status reports conflict-pending and subscribers are notified until explicit resolution completes

#### Scenario: Unsubscribe stops notifications
- **WHEN** a subscriber unsubscribes
- **THEN** it receives no further status notifications

### Requirement: Partition reset and storage reporting

The cache SHALL provide an explicit operation to purge all durable state (rows, pending changes, staging, and cursor metadata) for a partition, for logout/POV-wipe flows. It SHALL also expose storage usage estimates where the platform supports them, and SHALL reject explicitly where unsupported rather than reporting fabricated numbers.

#### Scenario: Reset partition purges state
- **WHEN** application code resets a partition
- **THEN** rows, pending changes, staged data, and cursor for that partition are removed, and a subsequent pull bootstraps from the server

#### Scenario: Reset does not affect other partitions
- **WHEN** one POV partition is reset
- **THEN** cached state for other partitions in the same database is unchanged

#### Scenario: Storage estimate unsupported
- **WHEN** storage estimation is unavailable on the platform
- **THEN** the operation rejects or reports unavailability explicitly instead of returning invented values
