# durable-client-batches Specification

## Purpose

Provides durable browser submissions and restart recovery through immutable request journals, negotiated remote replay, and transactional local acknowledgement.

## Requirements

### Requirement: Persist before dispatch

The executor SHALL persist a stable request ID, immutable serialized payload, endpoint/store/POV scope, protocol version, and recovery state before any network dispatch. Persistence failure SHALL prevent dispatch. Credentials SHALL be supplied at execution time and excluded from persisted envelopes.

#### Scenario: Storage failure
- **WHEN** journal preparation fails or storage quota is exhausted
- **THEN** no remote request is sent.

#### Scenario: Close before send
- **WHEN** the browser closes after preparation
- **THEN** the exact prepared operation remains discoverable on reopening.

### Requirement: Unknown remote outcomes
After ambiguous dispatch, the executor SHALL preserve the journal across restarts. Recovery SHALL query a supported outcome API or use negotiated safe replay of the unchanged request. Temporary lookup failure SHALL retain lookup eligibility without granting replay permission. If both recovery paths are unavailable, or recovery has terminally expired, the executor SHALL require explicit reconciliation.

#### Scenario: Lost acknowledgement
- **WHEN** the server committed but the browser closed before storing its response
- **THEN** recovery obtains the original result without duplicating effects when replay is supported.

#### Scenario: Unsupported recovery
- **WHEN** the outcome is uncertain and the endpoint offers neither safe replay nor outcome lookup
- **THEN** the executor preserves the journal and exposes reconciliation-required without automatic resend.

#### Scenario: Outcome-only recovery
- **WHEN** dispatch loses its response and the outcome service is temporarily unavailable
- **THEN** a later recovery can acknowledge a verified result without resending the operation.

### Requirement: Frozen submission and later edits

An in-flight envelope SHALL remain immutable, including operation order, payload, IDs, cursor, and local generations. Later edits SHALL be represented separately. An explicit revised operation SHALL receive a new request ID after the earlier outcome is reconciled.

#### Scenario: Edit during request
- **WHEN** a user changes a submitted row before its acknowledgement
- **THEN** the submission remains unchanged and the later edit survives as pending.

### Requirement: Transactional acknowledgement

The storage contract SHALL allow journal acknowledgement to share the consumer’s native transaction. Local application of results and journal completion SHALL commit together. Network I/O SHALL execute outside that transaction.

#### Scenario: Acknowledgement abort
- **WHEN** local result application fails halfway
- **THEN** both consumer changes and journal completion roll back so recovery remains possible.

### Requirement: Cross-tab execution and scope

Executors SHALL coordinate recovery per endpoint/store/POV and journal record, persist state transitions conditionally, and prevent stale owners from applying acknowledgements. Responses SHALL remain scoped to the originating identity. Server replay protection SHALL cover duplicate dispatch after owner failure.

#### Scenario: Two recovery tabs
- **WHEN** two tabs attempt recovery of one request
- **THEN** one owns local reconciliation and duplicate remote dispatch cannot duplicate effects under the replay contract.

#### Scenario: POV changes
- **WHEN** a response arrives after the UI changes POV
- **THEN** only its original partition is reconciled and credentials for another principal are never substituted silently.

### Requirement: Recovery lifecycle and retention

The executor SHALL expose prepared, possibly-sent, acknowledged-awaiting-application, completed, and reconciliation-required outcomes or equivalent observable states. Unknown operations SHALL survive cleanup and schema/reset actions until explicitly reconciled. Terminal cleanup SHALL obey configured retention.

#### Scenario: Journal version changes
- **WHEN** a restart encounters an unsupported persisted envelope version
- **THEN** the executor reports recovery-required and retains it without sending or deleting it.

#### Scenario: Cancel after dispatch
- **WHEN** a caller cancels an uncertain operation
- **THEN** the executor reports local cancellation without treating remote effects as rolled back.

### Requirement: Independent reusable browser module

The durable executor SHALL accept transactional storage and transport interfaces independently of cached tables and remote LINQ providers. Its IndexedDB implementation SHALL be optional and permit reuse of an existing database and transaction scope.

#### Scenario: Standalone Sheets caller
- **WHEN** a caller journals a serialized Sheets command
- **THEN** it can use the module without constructing a BrowserCachedStore or importing a remote query compiler.
