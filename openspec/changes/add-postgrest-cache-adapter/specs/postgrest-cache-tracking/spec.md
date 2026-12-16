# Spec Delta

## Purpose

Provides PostgreSQL-backed cache tracking and synchronization exposed through PostgREST RPC: companion metadata with triggers, transactional snapshot/incremental pulls, whole-batch conditional push in one database transaction, retention and maintenance.

## ADDED Requirements

### Requirement: Explicit SQL cache installation

The adapter SHALL expose an idempotent callable installation (setup function and/or migration SQL) for cacheable tables that validates stable keys and references, creates companion metadata and clock/store/receipt structures, installs insert/update/delete triggers, creates the RPC functions, and advertises readiness only after successful installation. Business-table columns SHALL retain their existing schema.

#### Scenario: Existing populated table
- **WHEN** installation runs against a populated table while writers are active
- **THEN** initialization and trigger activation cover all rows without an untracked write window

#### Scenario: Unsupported schema rejects early
- **WHEN** installation targets incompatible identity schema or missing privileges
- **THEN** it rejects explicitly before advertising any table as cacheable

### Requirement: Transactional companion metadata

Companion entries SHALL retain row keys, server-assigned sequence from the per-store transactional clock, deletion state, and `creationRequestId` where applicable. Triggers SHALL track writes from every database client in the business transaction and SHALL advance the clock under row lock. Deleted entries SHALL preserve retry mappings until configured expiry.

#### Scenario: External update via any client
- **WHEN** raw SQL or a PostgREST table write changes a business row and commits
- **THEN** incremental synchronization exposes that change

#### Scenario: External rollback
- **WHEN** a transaction changes or deletes rows and rolls back
- **THEN** its companion and clock changes also roll back and no cursor boundary advances

### Requirement: RPC snapshot and incremental pulls

Pulls SHALL execute as single RPC calls returning complete snapshots or incremental rows/deleted keys since an opaque cursor scoped to store, authorization generation, and schema generation. Paginated bootstrap SHALL pin one clock boundary (snapshot token) so concurrent commits appear in that snapshot or the subsequent incremental pull without gaps.

#### Scenario: Concurrent commit during bootstrap
- **WHEN** a transaction commits after the snapshot boundary during paginated bootstrap
- **THEN** its change appears in the subsequent incremental pull without omission

#### Scenario: Incremental pull after snapshot
- **WHEN** a client pulls with a previously issued cursor
- **THEN** only changes after the cursor boundary are returned, newest-wins per identity, including deleted keys

#### Scenario: Expired cursor requires reset
- **WHEN** retention has advanced past a presented cursor boundary
- **THEN** the adapter signals reset-required instead of reporting no changes

### Requirement: RPC whole-batch conditional push

Push SHALL submit pending identity-based changes with one reference cursor in a single RPC call executing one database transaction. Conflict validation, business writes, companion updates, and creation receipts SHALL commit or abort together; one conflicting operation SHALL refuse the whole batch with zero mutations, explicit conflict keys, and pre-push remote changes.

#### Scenario: One conflicting record refuses all
- **WHEN** one submitted record changed remotely since the reference cursor
- **THEN** the RPC refuses the whole batch with the conflicting identity identified and no business or companion change persists

#### Scenario: Accepted batch commits together
- **WHEN** all operations pass conditional checks and constraints
- **THEN** all changes commit in the RPC transaction, generated values are returned, and the next cursor skips no unrelated concurrent change

#### Scenario: Execution error rolls back all
- **WHEN** a constraint fails after an earlier operation in the batch
- **THEN** all business writes, companion changes, and receipts from the batch roll back

### Requirement: Idempotent retries and identity mapping

Desired-state updates/deletes SHALL be accepted as reported no-ops per `store-cache-sync`, with responses returning affected counts, canonical accepted rows, identity mappings, and a safe next cursor. Insert retries by `creationRequestId` SHALL return the original assigned key (including after remote deletion) and refuse incompatible reuse. Temporary-ID parent/child batches SHALL remap keys transactionally in the RPC transaction.

#### Scenario: Lost insert response
- **WHEN** the server committed an insert but its acknowledgement was lost
- **THEN** retrying its `creationRequestId` returns the same assigned ID without another insert

#### Scenario: Related offline inserts
- **WHEN** a batch inserts a parent and child using temporary IDs
- **THEN** remote keys and references commit together and mappings are returned atomically

#### Scenario: Reused request with different content
- **WHEN** a `creationRequestId` is retried with incompatible creation data
- **THEN** the batch refuses explicitly without creating another record

### Requirement: Maintenance, retention, and authorization boundaries

The adapter SHALL expose a callable maintenance RPC honoring configured retention: eligible tombstones/receipts are reclaimed and the oldest cursor boundary advances consistently, invalidating earlier cursors. RPC functions SHALL run under the caller's database role/RLS authority without silent privilege escalation, and cursors SHALL bind store, authorization generation, and schema generation.

#### Scenario: Maintenance invocation
- **WHEN** host code invokes maintenance with a configured retention policy
- **THEN** eligible metadata is reclaimed, earlier cursors require reset, and repeated invocation is a safe no-op when nothing is eligible

#### Scenario: Cross-authorization cursor rejected
- **WHEN** a cursor issued under one authorization generation is presented under another
- **THEN** the adapter rejects explicitly requiring an authorized complete refresh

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
