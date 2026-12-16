# Design

## Context

See proposal.md and the `provider-mongodb` main spec. Today: `MongoProvider.from()` returns `MongoQueryable` (read-only, aggregate-only `MongoDbLike`), `doExecute`/`beginTransaction` reject explicitly, `declare table: never`. Knex (`KnexTable extends ATable`, `doExecute`, `KnexTransaction`) and IDB (`IndexedDbTable`, scoped transactions) are the writable reference shapes. Core `WriteCommand` kinds: insert/update/delete/deleteFrom/upsert/mergeFrom, with `assertWriteAllowed` whole-table guards and owner checks.

## Goals / Non-Goals

Add opt-in writable roots + topology-gated session transactions with cross-provider CUD parity, leaving every read path byte-identical.

**Non-Goals:** cache adapter/push (separate, independent change that must not depend on these LINQ roots), change streams, `$out/$merge`, cross-database transactions, schemaless write inference, altering `from()` semantics.

## Decisions

### Opt-in writable roots alongside read-only `from()`

Add `store(collection)` returning `MongoTable extends ATable<Entry, string>` (mirroring idb `store()` alias and Knex table roots); `from()` keeps returning `MongoQueryable`. Removing `declare table: never` only for the writable root type. This preserves existing callers/tests that assert read-only `from()` roots.

### Declared stable keys are mandatory for writes

Extend collection schema options with `keyFields` (dotted paths allowed, `_id` permitted/mapped). Writable-root construction for a collection without declared keys rejects explicitly. Match objects compile through the existing scalar-schema/`$literal` predicate machinery (no raw operator injection), reusing guards so missing/null/array semantics match reads. Updates apply `$set` of patch fields (plus declared codec encoding); deletes filter by key equality.

### Command mapping and explicit boundaries

- insert: `insertOne`/`insertMany` (clone inputs; never mutate caller docs; generated `_id` stays server-side, returning re-reads by inserted ids).
- update/delete: `updateOne/Many`/`deleteOne/Many` from compiled match; counts map matched/modified/deleted to shared outcome semantics (verify parity vs Knex `affected`).
- upsert: `updateOne(..., { upsert: true })`/`bulkWrite` replace/update per command shape.
- deleteFrom: supported only when predicate compiles to the declared scalar filter subset with key-bounded matching; otherwise explicit rejection (no client-side scan-then-delete fallback in v1).
- mergeFrom: supported only for same-context/same-db sources mappable to keyed upserts; cross-context sources reject explicitly before mutation (no hidden transfer).
All commands pass `assertWriteAllowed` first (whole-table guard parity) and owner/context checks like Knex.

### Returning rows

Insert: re-read by inserted ids post-write. Update/upsert: re-read matched keys post-write (post-image). Delete: snapshot matched docs pre-delete (pre-image) — same convention Knex documents. In transactions, returning reads run inside the session.

### Sessions and topology gating

Provider gains optional caller client access for `startSession` (structural type addition; handle stays caller-owned, never closed). `beginTransaction` probes topology (session creation + `hello`/driver topology type or transactional capability check) and rejects explicitly on standalone with a topology-named error. Transaction object implements commit/rollback/endSession; all writable ops accept `{ session }`. Scoped transactions validate target ownership like Knex. Retryable transaction errors (`TransientTransactionError`/`UnknownTransactionCommitResult`) surface as execution errors for caller retry — no silent auto-retry in v1 (documented).

### Structural driver surface + fake

Extend `MongoCollectionLike` with `insertOne/Many`, `updateOne/Many`, `deleteOne/Many`, `bulkWrite`, `findOne` (for returning/re-reads); `MongoDbLike` gains optional session factory. `FakeDb` implements these over in-memory docs plus a transactional snapshot shim (clone-on-begin, swap-on-commit) so offline tests can pin rollback/commit/standalone-rejection semantics. Real-driver live tests gated on `MONGO_CONNECTION_STRING`, replica-set cases skipped/pending on standalone like the PG-cache pattern.

### BSON/codec handling on writes

Encode through declared `codecs` (inverse direction documented: codecs are decode-side today — write path requires explicit encode or raw BSON passthrough for driver-native values; unencodable/plain-object ambiguity rejects with field context). `_id` values pass through as driver BSON when typed as such; serialized string/number keys map per schema kinds. Numeric safety follows existing decode policy (no silent rounding of Long/Decimal128 writes).

## Risks / Trade-offs

- Topology detection variance across drivers/deployments → capability probe + explicit rejection; live standalone test pins the rejection path.
- Multi-document writes without session are non-atomic → error surfaces partial progress explicitly; transactions are the atomic path (mirrors cache-sync needs).
- Codec asymmetry (decode-only today) → design task must define encode contract or restrict writes to raw/declared-serializable values; spec scenario pins rejection behavior either way.

## Migration Plan

Additive: no changes for read-only callers. `declare table: never` removal and new exports are backward-compatible type additions. Rollback: writable roots unused = previous behavior; no data migration. Sequencing: independent of `add-mongodb-cache-adapter` in either order — the adapter uses driver sessions directly and must not wait for or consume these LINQ roots.

## Import boundaries

Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md). MongoDB default entry owns direct query/CRUD. MongoDB/cache-server owns synchronization independently. Direct provider roots and session integration must not re-export or initialize synchronization.

Verify packed ESM/CJS loading, declaration isolation, and browser module graphs. Browser client entries exclude remote LINQ implementations, query compilers, drivers, and server setup/assets. Driver-backed server entries may use their driver without depending on direct provider classes. Shared low-level transport code remains reusable. The shared separation change owns common boundary tooling and canonical Knex migration. This change owns its concrete entry implementation and checks.
