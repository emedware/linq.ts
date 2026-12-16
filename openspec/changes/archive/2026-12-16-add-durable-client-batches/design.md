# Design

## Context

BrowserCachedStore persists pending rows and applies acknowledgements atomically, but currently builds submitted generations in RAM immediately before transport.push. CacheSyncPushRequest has a cursor and changes without a request-level identity. Knex has creation receipts, which recognize inserted identities but do not capture a whole push result. Shared IndexedDB transaction helpers already permit one database scope. The existing browser-cache spec requires RAM-only unresolved pull candidates, which this design preserves.

See proposal.md and the three delta specs for required behavior. add-provider-entrypoint-separation is being implemented independently and precedes this change.

## Goals / Non-Goals

Provide reusable durable execution and atomic cache integration. Expose uncertain outcomes explicitly when the endpoint cannot provide replay protection. Sequential multi-request workflows may journal submissions, but this initial change offers automatic replay only for an adapter-declared safe atomic operation. It does not invent remote rollback for independent requests.

## Decisions

### Optional entries and ownership

Proposed entries are core/durable-batches for serializable envelopes, storage/executor interfaces, and state transitions, and idb/durable-batches for optional IndexedDB storage and browser coordination. Both follow provider-entrypoints. Core depends on protocol/runtime-neutral helpers rather than idb/cache or a remote provider. The cache imports this module internally. Standalone coordinated Sheets clients can opt in without constructing cached tables.

The caller registers an allowlisted operation kind, transport executor, and acknowledgement handler. Persist data payloads, operation version, stable request ID, authenticated identity label, endpoint/store/POV, reference cursor/replay epoch, local generations, and state. Recreate handlers from the registry after reload. Functions, access tokens, and authentication headers are not serialized. Scope identity is not authorization. Resolve fresh credentials for the original scope or pause for reauthentication.

### State transitions and storage seam

Prepare freezes a serialized operation and commits it before send. Mark possibly-sent durably before invoking transport, accepting that a crash in between can conservatively classify an unsent operation as uncertain. Persist received terminal results as acknowledged-awaiting-application when local application cannot happen immediately. Apply through the consumer's transaction and mark completed atomically. Repeated local acknowledgement uses conditional state transitions and generation checks.

Storage exposes transactional journal reads/writes and an acknowledgement hook running inside the host transaction scope. The IDB adapter can create its own database for standalone use or share cache object stores in an existing database. Use the existing native transaction lifecycle rules, with network work outside native transactions. localStorage may hold a convenience recovery indicator but has no authority over journal state.

A browser storage commit gives recovery within normal persistence guarantees. Quota errors prevent send, and storage clearing or eviction can remove recovery state. Document this boundary without claiming survival of user deletion or device storage failure.

### Frozen requests and cache acknowledgement

Use one active submission per cache partition. Snapshot pending generations and reference cursor atomically into the journal. New local writes produce newer generations and do not rewrite the envelope. While its remote outcome is uncertain, block operations that would advance that submission's baseline or replace it. A known refusal finishes the attempt, retains pending edits, and exposes normal RAM-only conflict review. A resolved replacement batch gets a new ID.

A received successful result maps IDs/references, merges canonical rows, reapplies later local generations, updates cursor, and completes the journal in one transaction. If a browser closes before this commit, retrieve or replay the same result and repeat reconciliation. Cursor expiration or schema migration preserves the journal as recovery-required until mappings and uncertain effects are explicitly resolved. RAM-only pull candidates remain RAM-only and are re-fetched after reload.

### Remote replay handshake

Extend describe with an optional replay capability and a server-issued replay epoch/token. Stable request envelopes carry that epoch/token, request ID, and original serialized operation. A validated fingerprint covers operation kind, scope, protocol version, and canonical payload. IDs are unique random values generated once at preparation, distinct from per-insert creationRequestIds.

Replay-capable endpoints check receipts before cursor freshness for the same authenticated and compatible schema scope, since the original accepted cursor can age while the receipt remains valid. Return the original terminal payload, not a reconstruction from current rows. Clients apply that historical acknowledgement first, then pull later changes. A refusal is also terminal for that request ID. Reusing an ID with changed bytes/meaning rejects before mutation. Replay capability is opt-in and additive for existing transports.

Store a receipt and accepted business effects in the same transaction. Serialize concurrent duplicate IDs through a uniqueness constraint and transaction locking. Refusals can be recorded after a business transaction aborts under the same request-level authority, without turning a crash before receipt persistence into a successful commit. The first implementation adds this support to the existing SQLite/PostgreSQL Knex server, using the canonical server entry from the separation change. Existing per-insert receipts remain necessary for identity-level reconciliation.

### Retention and stale attempts

A receipt miss alone cannot distinguish an old accepted request from a new request after cleanup. Use server-issued validity epochs/windows. Keep all receipts for an issuance epoch until every token from that epoch is invalid, then reclaim. A request outside the valid epoch is never executed as a fresh operation. Do not rely on browser timestamps. Return replay-expired with manual recovery information. Reauthentication and authorization revocation are checked before revealing a stored result.

### Sheets integration boundary

The coordination plan gains request envelopes and receipt validation for opted-in durable operations. Accepted native business changes and their receipt must be in the same Sheets batch. Operations currently spread over append and metadata calls remain reconciliation-required until the atomic planner supports them. Cache setup uses companion sheets, and standalone coordinated writes need a minimal receipt sheet installed by coordination setup. Human edits retain the agreed between-apps concurrency boundary.

The shared journal only invokes replay when the endpoint advertises the capability. It does not acquire a client lock that authorizes later unguarded remote writes. Apps Script server locks cover request processing, and duplicate receipt lookup executes under that authority.

### Cross-tab recovery

Reuse browser coordination and conditional journal transitions with a persisted local ownership generation. A stale local owner cannot acknowledge after takeover. Browser pause or crash can still produce duplicate remote submissions, so endpoint request deduplication remains essential. Switching POV keeps request identity and target partition fixed. Explicit cancel/discard does not imply remote rollback. Unknown attempts remain inspectable and require an explicit recovery decision.

## Risks / Trade-offs

- Retained terminal results may be large. Bound request/result size and expose server-controlled retention.
- Browser closure may occur at any state transition. Add fault injection around every persistence/send/ack boundary and test real reopen behavior.
- Other adapters are under development. Shared protocol fields are owned here, while each adapter implements receipts in its existing transaction/batch boundary.
- A conflicting pull intentionally has no durable candidate cursor. Store only the push submission and any actual terminal reply needed for recovery, preserving the existing conflict model.

## Migration Plan

Land after entrypoint separation. Add optional wire fields and discovery without changing legacy endpoints. Introduce the cache journal store through an explicit database upgrade that preserves pending edits. An old cache without an in-flight record cannot reconstruct a previously lost RAM-only submission, so expose conservative legacy reconciliation rather than fabricate an exact retry. Deploy replay-capable server receipts before enabling automatic replay. Retain recovery readers for old envelope versions or surface explicit unsupported-version recovery. Document disabling recovery while requests are outstanding as an explicit application action.
