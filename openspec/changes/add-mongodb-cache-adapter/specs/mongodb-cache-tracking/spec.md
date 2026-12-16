# Spec Delta

## Purpose

Provides MongoDB-backed bidirectional cache synchronization: companion metadata, capability-gated setup, snapshot/incremental pulls, transactional conditional pushes with opaque cursors, retention/maintenance, and explicit push refusal where topology cannot honor whole-batch atomicity.

## ADDED Requirements

### Requirement: Explicit Mongo cache setup

The adapter SHALL expose an idempotent setup operation over a caller-owned MongoDB handle that validates declared stable keys, creates companion collections/indexes without changing business documents, and advertises cacheability only after successful installation.

#### Scenario: Setup on populated collections
- **WHEN** setup runs against collections that already contain documents
- **THEN** every existing document key is covered by companion metadata before cacheability is advertised

#### Scenario: Missing prerequisites reject early
- **WHEN** setup targets an unsupported topology for the requested mode (e.g. incremental requested without change-stream support, or invalid/duplicate keys)
- **THEN** setup rejects explicitly before advertising any table as cacheable

### Requirement: Capability advertisement

`describe()` SHALL advertise pull capability, push capability, incremental support, and pagination support per store/table, derived from a live topology probe. Push SHALL be advertised only where multi-document transactions are supported (replica set/sharded). Clients SHALL be able to discover topology limits before issuing a push.

#### Scenario: Transactional topology advertises push
- **WHEN** a client describes a Mongo-backed store on a replica-set deployment
- **THEN** the result states pull and push are supported, with incremental support per change-stream availability

#### Scenario: Standalone advertises pull-only honestly
- **WHEN** a client describes a Mongo-backed store on a standalone deployment
- **THEN** the result states pull is supported and push is not, with the topology reason recorded

### Requirement: Snapshot and incremental pulls

Pulls SHALL return complete snapshots or incremental changes with an opaque cursor scoped to store, authorization context, and schema generation. Paginated bootstrap SHALL be gap-free under concurrent writes when a consistent snapshot boundary is available; where only snapshot-at-read is possible, the adapter SHALL label the mode honestly and require a follow-up incremental pull to close gaps.

#### Scenario: Paginated bootstrap under concurrent writes
- **WHEN** documents are inserted/updated/deleted during a paginated bootstrap
- **THEN** completing the snapshot plus the subsequent incremental pull reconstructs committed state without gaps, or the adapter reports snapshot-only mode requiring full re-download

#### Scenario: Incremental pull after snapshot
- **WHEN** a client pulls with a previously issued cursor on a change-stream-capable deployment
- **THEN** only changes after the cursor boundary are returned, including deleted keys

#### Scenario: Expired cursor requires reset
- **WHEN** retention has advanced past a presented cursor boundary
- **THEN** the adapter signals reset-required instead of reporting no changes

### Requirement: Transactional conditional push

Where transactions are supported, push SHALL submit pending identity-based changes with one reference cursor inside a single multi-document transaction. Conflict validation, business writes, companion updates, and creation receipts SHALL commit or abort together, with one conflict refusing the whole batch.

#### Scenario: Accepted batch commits atomically
- **WHEN** all operations pass conditional checks inside the transaction
- **THEN** all documents, companion entries, and receipts commit together, generated values are returned, and the next cursor skips no unrelated concurrent change

#### Scenario: One conflict refuses the whole batch
- **WHEN** one submitted record changed remotely since the reference cursor
- **THEN** the transaction aborts, the batch is refused with the conflicting identity identified, and no document or companion change persists

### Requirement: Push responses, retries, and remapping

Accepted push responses SHALL return pre-push remote changes, affected counts, canonical accepted rows, identity mappings, and a safe next cursor per the `store-cache-sync` contract. Insert retries by `creationRequestId` and temporary-ID/FK remapping SHALL follow the same contract rules inside the transaction.

#### Scenario: Lost insert response retries by creationRequestId
- **WHEN** a committed insert's acknowledgement was lost and the same `creationRequestId` is retried with identical content
- **THEN** the original assigned ID is returned without another insert; incompatible reuse refuses explicitly

#### Scenario: Related offline inserts remap transactionally
- **WHEN** a batch inserts parent and child with temporary IDs and declared foreign keys
- **THEN** server keys and references commit together in the transaction and mappings are returned atomically

### Requirement: Push refusal where atomicity is unavailable

On topologies without multi-document transaction support the adapter SHALL reject every push explicitly before any mutation, SHALL advertise `push: false` in `describe()`, and SHALL leave business collections byte-identical. It SHALL NOT fall back to non-atomic per-document writes.

#### Scenario: Standalone push rejected without mutation
- **WHEN** a client pushes any non-empty batch to a standalone-backed adapter
- **THEN** the push rejects with an explicit topology error and no collection changes, matching the advertised capability

### Requirement: Companion metadata and maintenance

The adapter SHALL maintain companion metadata keyed by full business identity with change ordering, deletion tombstones, creation receipts, and retention state. Transactional pushes SHALL update companion entries and receipts inside the same transaction as business writes; change-stream capture SHALL record external writes. A callable maintenance operation SHALL reclaim eligible metadata and advance the retention floor consistently for cursors and retry horizons.

#### Scenario: External write captured
- **WHEN** a document is inserted/updated/deleted through any client and committed
- **THEN** the next incremental pull exposes that change (change-stream mode) or a full snapshot pull exposes it (snapshot-only mode)

#### Scenario: Maintenance expires old cursors
- **WHEN** maintenance runs with a retention policy that reclaims needed history
- **THEN** earlier cursors require reset and repeated maintenance invocations are safe no-ops when nothing is eligible

### Requirement: BSON and serialization boundaries

Rows crossing the transport SHALL be serialized through explicit codecs so driver BSON types survive predictably; values without a declared codec SHALL reject explicitly before mutation or cursor advancement. Business `_id` handling SHALL follow the descriptor key mapping and SHALL NOT silently invent keys.

#### Scenario: ObjectId identity round-trips
- **WHEN** a collection key is an ObjectId
- **THEN** pull returns it in the declared serialized form and incremental deletes reference the same identity

#### Scenario: Unencodable value rejects
- **WHEN** a pulled/pushed value has no declared codec
- **THEN** the operation rejects with the field/table context instead of dropping or stringifying it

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
