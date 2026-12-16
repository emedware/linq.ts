# Design

## Context

See proposal.md for motivation and specs for acceptance behavior. AStore, AExecutor, ATable and BoundTable already centralize command dispatch and scoped table ownership. Cache interception can reuse that boundary for verbs and lq. Current IndexedDbTransaction forwards to independently committed runIdbCommand calls. The provider-indexeddb requirement currently rejects cross-store atomicity, so the included delta explicitly extends it. Existing Knex inspection, transactions, and SQLite tests provide server integration points. There is no existing generic browser-to-server synchronization transport.

## Goals / Non-Goals

Provide transparent local table writes and explicit store synchronization across related tables. Keep one current local state plus pending changes and conflict candidates. Automatic reconnect synchronization is a follow-up module. Additional server adapters follow the same contract in later changes.

## Decisions

### Optional entries and command boundary

Proposed entries are core/cache-sync for serializable contracts, idb/cache for browser orchestration, and knex/cache for setup, adapter, and maintenance. Reuse AStore/ATable ownership and read delegation. Intercept normalized CUD execution to evaluate predicates and patches locally, persist affected identities and final desired field values, and coalesce repeated edits. An insert followed by a local delete cancels before submission. Source-driven commands resolve locally inside the transaction and send concrete changes. Ordinary write options carry no cursor or revision.

Use a transport interface with describe, pull, and push plus an injected fetch client and framework-neutral request handlers. Authentication and routing are supplied by the host. Include a runnable HTTP example. Provider descriptors declare cacheable tables, keys, generated numeric identities, serialization, foreign keys, schema generation, and cursor capabilities. Cache complete tables visible to the authenticated POV.

### Durable state and candidate reconciliation

IndexedDB owns rows, coalesced pending changes, temporary-key allocation, creationRequestIds, schema metadata, acknowledged cursor, and synchronization coordination. localStorage may remember the selected POV or UI preferences. A candidate cursor is never persisted separately from the rows it acknowledges.

Pull stages the complete response, including paginated changes, before activation. On conflict, candidate cursor and conflicting remote values remain in RAM, the durable cursor stays unchanged, and push blocks. Application code explicitly accepts remote, keeps local, or supplies replacement values. Successful reconciliation atomically publishes the acknowledged remote state and revised pending edits. Keeping local authorizes that edit relative to the newly received state. No historical revisions are stored. Browser closure discards the RAM candidate and repeats the pull from the durable cursor. Other tabs can independently re-fetch candidates.

Serialize synchronization per partition with cross-tab coordination and recoverable ownership. Snapshot submitted local generations and acknowledge only those generations. Revalidate local generations before applying responses so edits from another tab remain pending. A conflict observed by one tab must prevent another tab from unknowingly advancing that partition's cursor past unresolved pending edits. Durable pending entries plus the acknowledged cursor allow any new owner to rediscover conflicts. Existing roots and responses remain bound to their original POV when setPOV changes selection.

### Atomic push and response cursors

A push supplies one acknowledged cursor and a concrete store batch. Server validation obtains a transactionally consistent set of remote changes since that cursor. Any real conflict refuses the whole batch. Desired-state updates already matching their submitted fields and absent-row deletes are accepted no-ops. Compare normalized typed values and retain unrelated remote fields. Return pre-push remote changes, explicit conflict keys on refusal, physical affected counts, no-op outcomes, canonical accepted rows, generated-key mappings, and a safe next cursor.

The next cursor must not skip unrelated writes. Candidate state incorporates pre-push changes and canonical accepted results before cursor persistence. If the response is lost, the old durable cursor drives a retry. Persist newly submitted creation data and local generations so later edits are distinguished from retries of the original creation.

### Provider tracking and safe boundaries

Each SQL table receives companion metadata keyed by the full business identity, with lu_ts, deleted, creationRequestId, and server change-order information. Install insert/update/delete triggers and bootstrap existing rows under an installation transaction with the required locks. Trigger bodies participate in every writer's transaction. Adapter-provided creationRequestId is attached to the trigger-created companion entry in the same transaction. Enforce uniqueness in the authenticated synchronization namespace and retain a creation fingerprint to reject incompatible retries. External inserts carry no creation request.

A timestamp or sequence assigned before commit alone is insufficient for reliable cursors. For the initial SQL adapters, use a per-store transactional clock protected by a write lock. Every tracking trigger acquires and advances that clock before completing its write. Pull establishes its snapshot and clock boundary under the corresponding lock. Push takes that boundary lock before conflict reads and writes. PostgreSQL uses transactional row locking, and SQLite uses its serialized write transaction boundary. Keep the lock order consistent and surface serialization/deadlock errors as retryable execution failures. Pagination reads a staged consistent snapshot or retained snapshot token. Never advance a watermark using the largest observed row alone.

This lock deliberately serializes tracked writes within a store. It provides a tractable initial correctness model covering raw SQL writers. A future adapter can use a commit-aware change feed behind the same cursor contract. Cursors encode store, authorization generation, schema generation, retention epoch, and server boundary opaquely.

### Generated IDs and dependencies

Allocate negative temporary integer keys atomically across tabs, validating that the configured server key domain reserves them. Discover SQL foreign keys and allow explicit declarations. Topologically order inserts, remap references, and order deletes appropriately within one server transaction. Handle cycles using supported deferred constraints or reject the unsupported batch before mutation. Support composite stable identities, but generated-ID remapping initially applies to declared single numeric generated keys.

Return temporary-to-server mappings. Apply primary keys, foreign keys, canonical rows, and remaining pending references together in a native IndexedDB transaction. creationRequestId recognizes a committed insert whose acknowledgement was lost, including after deletion. Retain the identity mapping and original creation fingerprint in the tombstone through the retry window. Retrying an insert subsequently deleted remotely reports that deleted outcome rather than recreating it.

### Retention, schema, and POV

Expose an idempotent maintenance function with server-configured retention. Reclamation advances the oldest supported cursor and creation retry horizon consistently. Expired requests require a complete download and explicit reconciliation of pending inserts whose receipts may have expired. Schema changes similarly download a fresh snapshot into staging and retain pending changes for resolution before activation.

Partition caches by endpoint/store/POV. POV is a UI selection, while server request authentication supplies authority. Bind cursors to that authorization context. Host code provides an authorization-generation change signal when visibility changes independently of tracked rows, causing a complete authorized refresh. This is a required transport integration point for access-controlled deployments.

## Risks / Trade-offs

- Per-store tracking locks serialize writes. Benchmark representative batch sizes and document the initial throughput trade-off.
- Native IndexedDB transactions auto-close across asynchronous boundaries. Queue database work within their active lifecycle, perform network I/O outside them, and resolve success on native completion.
- An atomic server commit and a later local acknowledgement cannot share one transaction. Retry recognition and pending generations bridge that gap.
- Cross-tab crashes discard RAM candidates. Preserve the acknowledged cursor and pending writes so candidates can be downloaded again.
- Large complete-table snapshots require staging and pagination. Activate only complete reconciled snapshots.

## Migration Plan

Ship additive optional entries with ESM/CJS/types and import-isolation checks. Applications run explicit provider setup, expose authenticated transport handlers, declare POV selection, and initialize the cache. Installation verifies stable keys and FK declarations before enabling cacheability. Deploy schema changes with a new schema generation and require fresh downloads. Disable cache clients before removing server tracking infrastructure. Configure and schedule maintenance through application-owned server code.
