# Design

## Context

See proposal.md for motivation and specs. `MongoProvider` is read-only by original design: archived `add-mongodb-provider` excluded writes/sessions/transactions, `doExecute`/`beginTransaction` reject explicitly, and `MongoDbLike` exposes only `collection().aggregate()`. The Knex adapter (`knex-cache-tracking`) proves the contract shape: companion metadata + per-store clock + opaque cursors + `describe/pull/push/maintain`. Mongo has no triggers, so capture must come from its own mechanisms.

## Goals / Non-Goals

Ship bidirectional Mongo caching directly: snapshot pulls everywhere, incremental via change streams where supported, transactional conditional push where multi-document transactions exist, explicit push refusal (`push: false`) where they do not. The adapter writes via the driver inside sessions — no `MongoProvider` write surface is required or added.

**Non-Goals:** writable LINQ provider roots / provider transaction API (`add-mongodb-writable-provider`, independent), non-atomic push fallback on standalone, watching with resume-token persistence across processes beyond cursor encoding defined here, sharded-cluster special cases beyond capability gating.

## Decisions

### Bidirectional directly, capability-gated by topology

`describe()` gains optional additive capability fields (`pull`, `push`, `incremental`, `pagination`) in `@linq.ts/core/cache-sync`; Knex adapters omit them (interpreted as fully capable). A setup/describe-time topology probe (session creation / hello topology type) determines push support: replica set/sharded ⇒ `push: true`; standalone ⇒ `push: false` and `push()` throws a typed error before touching collections. Rationale: the cache server only needs driver-level writes inside one session — exactly like Knex uses raw transactions — so LINQ writable roots are an unrelated surface. Alternative (wait for writable provider): rejected for sequencing; it would delay sync behind a general-purpose provider feature. Alternative (non-atomic per-document push on standalone): rejected — violates whole-batch atomicity in `store-cache-sync`.

### Transactional push shape

Push opens a client session + transaction, locks/reads the clock boundary inside it, validates conflicts against changes since the reference cursor, applies ordered changes (FK parent-first inserts, remapped deletes), writes companion meta + creation receipts (unique `namespace+creationRequestId`, fingerprint for incompatible-reuse refusal, tombstone retention for deleted-after-insert retries) in the same transaction, then commits. Retryable transaction errors surface as retryable execution failures; commit-result-unknown follows the existing lost-acknowledgement retry recognition.

### Companion collections mirror Knex metadata

Per-table `_linq_cache_meta_<table>` collections plus `_linq_cache_clock`, `_linq_cache_store` equivalents: business key fields, `seq` (long), `deleted`, `schemaGeneration`, `authGeneration`, timestamps. Unique compound index on key fields. Setup backfills existing keys under the same bootstrap rules as Knex (capability probe first, cacheable only after success). Business documents are never rewritten by setup.

### Capture: change streams primary, snapshot-only fallback

Incremental mode: `db.watch()`/collection watch with `fullDocument: 'updateLookup'`, assigning seq from the clock collection inside the capture path owned by setup/maintenance pull logic. Resume tokens are opaqueinside cursors (boundary = seq + encoded resume token snapshot). Standalone (no replica set): change streams unavailable → adapter operates snapshot-only: every pull is a full snapshot at a labeled boundary, incremental cursors return reset-required. Honest labeling over fabricated boundaries. Capture-process ownership (who runs the watcher) is an implementation decision constrained by tests: pull must never miss committed changes in incremental mode; if capture lags, pull waits briefly or signals retryable — never silently truncates.

### Snapshot pagination

Bootstrap paginates by `(seq, key)` over companion metadata joined to live documents, mirroring Knex pageCursor semantics (advance only past taken seq). Without change streams, snapshot boundary is the max seq observed at snapshot start; concurrent writes after boundary arrive only via next full snapshot — documented, and `describe` reports `incremental: false`.

### BSON serialization

Reuse Mongo codecs (`MongoCodecs`) where declared; default wire forms: ObjectId → string via descriptor fieldSerialization `string`, Date/Long/Decimal128 → tagged JSON-safe shapes defined in core cache-sync validation (additive, backward-compatible). Undeclared exotic values reject with context. `_id` maps through `keyColumns` explicitly; server-generated `_id`s are returned as mappings with canonical rows, never invented client-side beyond declared temp-key remapping.

### Retention/maintenance

`maintain({ retainOps, retainCreationReceiptsMs })` mirrors Knex: delete tombstones/meta older than floor, advance `oldest_boundary`, expired cursors → `CacheSyncResetError`. Idempotent; no-op when nothing eligible.

### Driver surface

Extend structural types minimally (`find`/`aggregate` already present; add `watch`, CRUD/bulk, sessions/transactions, index creation) behind the same caller-owned-handle rule: adapter never closes client, never requires the real driver at import time (peer dep already pinned `mongodb ^6`). Fake (`FakeDb`) gains watch/find/CRUD/session shims (transactional snapshot) for offline tests; live tests gated on `MONGO_CONNECTION_STRING` like PG cache tests, with replica-set push/incremental cases env-dependent and standalone push-refusal covered unconditionally in-fixture.

## Risks / Trade-offs

- Change-stream capture gaps (watcher downtime) → resume tokens + seq floor checks; gaps detected via sequence discontinuity surface as reset-required, never as “no changes”.
- Standalone deployments get snapshot pull only (no push, no incremental) → capability honesty in describe/setup; docs state replica-set requirement for bidirectional sync. No non-atomic fallback by design.
- Topology probe variance → describe re-probes rather than caching forever; push re-checks capability inside the request path so a topology change cannot silently enable non-atomic writes.
- Capability surprises for auto-sync users → capability fields + auto-sync honoring `push:false` (see `add-auto-cache-sync`) prevent implicit push loops on standalone.

## Migration Plan

Additive optional entry `@linq.ts/mongodb/cache-server`; no provider behavior changes. Setup is explicit and idempotent; removing the adapter = dropping companion collections (business data untouched). Rollback: stop serving transport, drop companions.

## Import boundaries

Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md). MongoDB/cache-server owns driver-backed synchronization, setup, handlers, and maintenance. Browser consumers use core/cache-http. Shared driver/type leaves remain independent of MongoProvider.

Verify packed ESM/CJS loading, declaration isolation, and browser module graphs. Browser client entries exclude remote LINQ implementations, query compilers, drivers, and server setup/assets. Driver-backed server entries may use their driver without depending on direct provider classes. Shared low-level transport code remains reusable. The shared separation change owns common boundary tooling and canonical Knex migration. This change owns its concrete entry implementation and checks.

## Durable submission integration

Use [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md) as the recovery contract. Advertise replay capability only on topologies where accepted business writes and request receipts share one multi-document transaction. Retain original terminal outcomes and reject expired replay epochs. Standalone or unsupported deployments remain explicit reconciliation-required.

Freeze submitted operations before dispatch and preserve later edits separately. A deliberate revised operation gets a new ID after the earlier outcome is reconciled. Existing no-blind-retry rules continue to apply to unsupported or uncertain operations, while negotiated replay sends the unchanged journaled request. Expired receipts require explicit reconciliation.
