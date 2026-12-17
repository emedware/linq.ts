# sheets-cache-sync Specification

## Purpose

Provides snapshot-based Sheets synchronization for browser caches with coordinated application conflicts, durable retry recognition, and explicit external-edit semantics.

## Requirements

### Requirement: Explicit setup and discovery

The adapter SHALL provide idempotent setup for configured native tables with stable keys and declared relationships. Setup SHALL persist server synchronization state and advertise readiness only after successful validation. Duplicate keys, damaged metadata, and unsupported schemas SHALL fail explicitly.

#### Scenario: Populated spreadsheet
- **WHEN** setup targets existing native tables
- **THEN** all valid identities receive an initial snapshot and existing formulas and unrelated cells are preserved.

### Requirement: Application-scoped consistency

The adapter SHALL advertise pull, push, pagination, and consistency scope. Conflict exclusion SHALL cover writers using the shared coordinator. Clients SHALL explicitly accept this scope before enabling pushes. Human edits SHALL be observed during scans with best-effort conflict detection.

#### Scenario: Unacknowledged mode
- **WHEN** a browser cache has not accepted participating-app consistency
- **THEN** push remains disabled with an actionable capability error.

#### Scenario: External edit
- **WHEN** a person changes a row between scans
- **THEN** a later observation returns its current value or deletion without promising an edit history.

### Requirement: Durable observed-state pulls

Each pull SHALL compare current decoded tables with durable observed state under coordination, recording rows and tombstones with opaque monotonic cursors. Cursors SHALL bind store, schema, authorization, and retention. Paginated responses SHALL refer to a retained immutable observed snapshot.

#### Scenario: Restart
- **WHEN** a different endpoint instance handles the next pull
- **THEN** it uses the same durable state and produces compatible cursor results.

#### Scenario: Pagination with app writes
- **WHEN** participating applications write after the first snapshot page
- **THEN** remaining pages preserve the captured snapshot and later pulls expose subsequent changes.

#### Scenario: Formula changes
- **WHEN** a formula effective value changes without an application write
- **THEN** a later scan exposes the newly observed value.

### Requirement: Whole-batch coordinated push

Push SHALL scan and reconcile before validating its reference cursor under the shared lock. One true conflict SHALL refuse the complete business batch. Acceptance SHALL commit all business changes, tracking updates, and insertion receipts in one native spreadsheet batch, then return canonical observed results and a safe cursor.

#### Scenario: Competing applications
- **WHEN** two application pushes change the same record from one cursor
- **THEN** at most one conflicting desired state is accepted and the other batch is refused.

#### Scenario: Mixed CRUD and push
- **WHEN** coordinated ordinary CRUD changes a row after the push reference
- **THEN** the subsequent push detects the intervening change.

#### Scenario: Native failure
- **WHEN** one native batch request is invalid
- **THEN** no business mutation or creation receipt from that push commits.

### Requirement: Desired-state retries and insertion receipts

Matching desired-field updates and already absent deletes SHALL succeed as explicit no-ops. Insertions SHALL use stable creationRequestId values with authenticated namespace and creation fingerprints. Retried requests SHALL recover the original identity even after deletion within retention.

#### Scenario: Lost insert acknowledgement
- **WHEN** an accepted insertion response is lost
- **THEN** retry returns its recorded identity without another append.

#### Scenario: Receipt mismatch
- **WHEN** a creationRequestId is reused with incompatible original data
- **THEN** the whole batch refuses before business mutation.

### Requirement: Identity and formula behavior

The adapter SHALL preserve declared supplied identities and formula protections. Configured generated numeric keys SHALL allocate positive server identities and remap negative temporary keys and declared references in the same accepted batch. Unsupported cyclic dependencies or formula writes SHALL reject before mutation.

#### Scenario: Parent and child
- **WHEN** a push inserts related records using temporary negative identities
- **THEN** allocated keys, references, rows, and receipts commit together.

#### Scenario: Formula patch
- **WHEN** a push attempts to overwrite a formula cell
- **THEN** the whole batch rejects without mutation.

### Requirement: Retention and recovery

A callable maintenance operation SHALL apply server-configured retention to tombstones, snapshots, and receipts. Expired or damaged cursor state SHALL require a complete download. Schema or authorization visibility changes SHALL invalidate affected cursors explicitly.

#### Scenario: Maintenance
- **WHEN** retention removes metadata needed by an old cursor
- **THEN** the next request signals reset-required rather than no changes.

#### Scenario: Changed schema
- **WHEN** native table columns change incompatibly
- **THEN** the adapter requests complete re-download and preserves client pending edits for resolution.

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

### Requirement: Scheduled synchronization and replay

Sheets cache clients and server handlers SHALL integrate quota scheduling while preserving whole-batch acceptance, durable request identity, and immutable payloads. Deferrals SHALL not advance the acknowledged cache cursor or clear pending edits. Receipt lookup and recovery requests SHALL consume their actual read/write budgets.

#### Scenario: Quota-deferred push
- **WHEN** a definite pre-mutation push is deferred for quota capacity
- **THEN** its durable batch ID and payload remain unchanged and pending edits and acknowledged cursor remain intact.

#### Scenario: Recovery traffic
- **WHEN** a push outcome is uncertain and durable recovery queries its receipt or replays it safely
- **THEN** recovery requests pass through scheduler admission and remain bounded by the original execution deadline or a separately explicit recovery attempt.

#### Scenario: Pull requires several scans
- **WHEN** a pull scans native tables and companion state through several API calls
- **THEN** scheduling accounts for those actual requests rather than charging the whole pull as one Google read.
