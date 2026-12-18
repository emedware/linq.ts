# browser-cache-auto-sync Specification

## Purpose

Provides automatic pull/push for the browser cached store: lifecycle triggers, single-flight cross-tab leader coordination, failure backoff, and a strict conflict barrier, so offline-first apps stay synchronized without manual calls or polling loops.

## Requirements

### Requirement: Automatic sync triggers

The auto-sync module SHALL run synchronization for the active partition on startup, on reconnection, and when the tab becomes visible again, and SHALL support optional debounced push after local writes and optional interval polling.

#### Scenario: Sync on reconnect
- **WHEN** the browser fires an `online` event while auto-sync is started and the tab is visible
- **THEN** the module runs a sync for the active partition

#### Scenario: Sync on becoming visible
- **WHEN** the tab transitions from hidden to visible while auto-sync is started
- **THEN** the module runs a sync for the active partition

#### Scenario: Debounced push after local write
- **WHEN** a local write creates pending changes and debounced push is enabled
- **THEN** a push is scheduled after the configured debounce delay, coalescing bursts of writes

#### Scenario: Paused while hidden or offline
- **WHEN** the tab is hidden or the browser is offline
- **THEN** scheduled automatic syncs are paused until visibility returns or reconnection occurs

### Requirement: Single-flight and leader coordination

Automatic sync SHALL be single-flight per partition: it SHALL never overlap with another automatic or explicit sync of the same partition, and SHALL treat a manual `pull()`/`push()`/`sync()` in progress as satisfying trigger requests. Across tabs sharing a partition, only the coordination leader SHALL run automatic sync.

#### Scenario: Trigger during in-flight sync
- **WHEN** a trigger fires while a sync for the partition is already running
- **THEN** no concurrent sync starts, and at most one follow-up sync runs after completion if state changed

#### Scenario: Non-leader tab stays idle
- **WHEN** two tabs share a partition with auto-sync started in both
- **THEN** only the leader tab performs automatic syncs

#### Scenario: Leader failure takeover
- **WHEN** the leader tab closes or crashes while auto-sync is started in another tab
- **THEN** the surviving tab becomes leader and resumes automatic sync

### Requirement: Failure backoff

Failed automatic syncs SHALL retry with exponential backoff and jitter, SHALL cap the delay, and SHALL reset backoff after a successful sync. Backoff state SHALL be in RAM only and SHALL NOT alter durable pending changes or the acknowledged cursor.

#### Scenario: Repeated failures back off
- **WHEN** automatic sync fails repeatedly (e.g. transport unreachable)
- **THEN** retry delays grow exponentially with jitter up to the configured cap, and pending changes remain durable

#### Scenario: Success resets backoff
- **WHEN** an automatic sync succeeds after failures
- **THEN** the next failure starts again from the minimum delay

### Requirement: Conflict barrier

Automatic sync SHALL never resolve conflicts implicitly. A conflicted pull outcome SHALL stop automatic push for that partition, SHALL surface the conflict through status, and SHALL resume automatic sync only after explicit resolution clears the candidate.

#### Scenario: Conflict stops auto-push
- **WHEN** an automatic pull returns a conflicted outcome
- **THEN** no automatic push runs for that partition until application code resolves the conflict

#### Scenario: Resolution resumes auto-sync
- **WHEN** application code completes explicit resolution for the partition
- **THEN** automatic sync resumes on the next trigger

#### Scenario: Reset-required surfaces without looping
- **WHEN** an automatic sync reports reset-required repeatedly without successful reconciliation
- **THEN** the module surfaces reset-required via status and does not tight-loop re-downloads

### Requirement: Auto-sync lifecycle

The module SHALL expose `start()`/`stop()` semantics (via a handle or options) such that stopping cancels timers and listeners, no sync starts after stop, and an in-flight sync is allowed to settle without corruption. Starting twice SHALL be idempotent or reject explicitly; it SHALL NOT create duplicate trigger subscriptions.

#### Scenario: Stop prevents further syncs
- **WHEN** auto-sync is stopped
- **THEN** no further automatic sync starts, even if triggers fire

#### Scenario: Dispose leaves store usable
- **WHEN** the auto-sync handle is disposed
- **THEN** explicit `pull()`/`push()`/`sync()` remain available and timers/listeners are removed

### Requirement: Optional invalidation hints

The module SHALL accept an optional host-supplied invalidation subscription that signals remote changes. A signal SHALL trigger a pull/sync subject to the same single-flight, leader, pause, and conflict-barrier rules; absence of hints SHALL NOT affect other triggers.

#### Scenario: Hint triggers pull
- **WHEN** the host invalidation subscription signals a remote change while auto-sync is started
- **THEN** the leader runs a sync for the active partition

#### Scenario: Hint during conflict barrier
- **WHEN** an invalidation signal arrives while a conflict is unresolved
- **THEN** no push runs, and at most a pull that preserves the existing candidate behavior runs

### Requirement: POV binding
Automatic sync SHALL run only for the partition active at trigger time and SHALL remain bound to that partition's POV. Switching POV SHALL stop automatic work for the previous partition in that tab and SHALL NOT leak responses across partitions.

An automatic run that completes after its partition or leadership changes SHALL leave the current partition’s retry state untouched.

#### Scenario: POV switch during auto-sync
- **WHEN** the POV changes while an automatic sync is in flight
- **THEN** the response updates only its originating partition, and subsequent automatic syncs target the new partition

#### Scenario: Failure after POV switch
- **WHEN** an automatic run fails after the tab switches POV
- **THEN** the failure schedules no automatic work for the newly active partition.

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
