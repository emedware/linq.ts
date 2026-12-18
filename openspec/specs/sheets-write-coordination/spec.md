# sheets-write-coordination Specification

## Purpose

Coordinates participating Google Sheets application writers through a shared server authority with explicit lifecycle and external-edit boundaries.

## Requirements

### Requirement: Shared operation ownership

The coordinator SHALL serialize participating application writes across users and sessions through one server authority. The critical section SHALL include fresh discovery, identity checks, preflight reads, mutation, and result capture. Lock ownership SHALL remain server-side for the operation lifetime.

#### Scenario: Two application writers
- **WHEN** two sessions submit conflicting operations concurrently
- **THEN** their critical sections execute serially.

#### Scenario: Disconnected client
- **WHEN** a browser disconnects during a write
- **THEN** the server completes or fails the operation and releases its lock without granting the browser reusable write authority.

### Requirement: Bounded waits and lifecycle

Lock acquisition SHALL have a configured bounded timeout. Timeout SHALL reject before mutation. Every completion path SHALL release acquired ownership, with contextual errors distinguishing timeout, definite failure, and indeterminate remote mutation.

#### Scenario: Busy endpoint
- **WHEN** acquisition times out
- **THEN** no business mutation occurs and the caller receives a retryable busy outcome.

#### Scenario: Failure during execution
- **WHEN** remote mutation may have succeeded before a network failure
- **THEN** the caller receives an indeterminate outcome and an append is not blindly retried.

### Requirement: Coordinated provider entry points

Opted-in CRUD and metadata preparation SHALL execute through the coordinator using the ordinary query/write interfaces. The server SHALL validate supported commands and enforce table identities and formula preservation. Any nested server work SHALL reuse the enclosing critical section.

#### Scenario: Equivalent write surfaces
- **WHEN** verbs or lq submit equivalent supported commands through a coordinated store
- **THEN** the same ownership, key checks, mutation rules, and results apply.

#### Scenario: Unsupported command
- **WHEN** a requested operation cannot execute with the advertised guarantees
- **THEN** it rejects before business mutation.

### Requirement: Atomic batch primitive

The coordinator SHALL expose validation and execution of one spreadsheet batch containing business mutations and companion changes. An accepted atomic batch SHALL use one native batch request. An oversized or unsupported batch SHALL reject before business mutation.

#### Scenario: Invalid batch member
- **WHEN** one native request is invalid
- **THEN** the native batch changes no business or companion cells.

#### Scenario: Oversized batch
- **WHEN** a request exceeds the supported resource limit
- **THEN** it rejects explicitly without splitting into partial commits.

### Requirement: Authenticated scope and status

The endpoint SHALL authorize spreadsheet, table, and operation access before execution. An optional status cell SHALL identify session/operation ownership and diagnostic timestamps. Stale or user-edited status SHALL have no authority over lock acquisition.

#### Scenario: Tampered status
- **WHEN** a user clears or edits the status cell while another operation owns the lock
- **THEN** a second application writer still waits or times out.

#### Scenario: Unauthorized request
- **WHEN** a caller requests a spreadsheet outside its allowed scope
- **THEN** the endpoint rejects without exposing or mutating its data.

### Requirement: External editing boundary

Capabilities and documentation SHALL scope exclusion to participating application writers. Human edits, formulas, and direct API writes outside the coordinator SHALL be described as external concurrent activity. The coordinator SHALL avoid claiming conditional-write isolation against them.

#### Scenario: Human edits during operation
- **WHEN** a person edits a target cell during the coordinated critical section
- **THEN** the contract reports the external-edit boundary and does not promise prevention of that race.

### Requirement: Independent provider entry points

This adapter SHALL conform to the shared provider-entrypoints capability for independent direct-access, synchronization-client, and server import graphs. Concrete public entries SHALL follow its design import-boundary mapping and pass packed runtime, declaration, and browser dependency checks.

#### Scenario: Isolated adapter consumption
- **WHEN** a consumer imports only the supported client, direct-provider, or server entry
- **THEN** its dependency graph contains only that role and permitted shared leaves, as defined by [provider-entrypoints](../../../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md).

### Requirement: Durable execution integration
Coordinated writes SHALL preserve the submitted identities and payloads and follow the durable-client-batches recovery contract.

Receipt lookup and replay SHALL verify request identity, payload fingerprint and authenticated scope before acknowledging a result. An expired or unverifiable receipt SHALL require explicit reconciliation.

#### Scenario: Interrupted durable operation
- **WHEN** a browser closes after an operation may have committed but before local acknowledgement
- **THEN** recovery follows [durable-client-batches](../../../add-durable-client-batches/specs/durable-client-batches/spec.md), preserves later edits, and avoids blind duplicate execution.

#### Scenario: Receipt identity mismatch
- **WHEN** a receipt shares the submitted request ID but belongs to different payload bytes or scope
- **THEN** recovery neither acknowledges the receipt nor re-executes the submission.

### Requirement: Quota admission and deferred execution

The coordinator SHALL integrate scheduler admission before its business critical section and SHALL release ownership before quota waits or backoff. Synchronous handlers SHALL return structured quota deferral with a retry delay. Definite deferral SHALL remain distinct from lock contention and indeterminate mutation.

#### Scenario: Deferred synchronous request
- **WHEN** Apps Script cannot obtain quota capacity within its admission budget
- **THEN** it returns quota deferral before business mutation, releases all ownership, and leaves no client-held write authority.

#### Scenario: Quota exhausted during preflight
- **WHEN** a definite read-only preflight step encounters a quota response while the operation owns the write lock
- **THEN** the coordinator exits the critical section before waiting and subsequent attempts repeat fresh validation.

#### Scenario: Failure after possible mutation
- **WHEN** a quota-like or network error occurs after an earlier mutation might have succeeded
- **THEN** the response preserves an indeterminate outcome and receipt/reconciliation recovery rather than classifying the whole operation as definitely uncommitted.
