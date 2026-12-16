# Proposal

## Why

`MongoProvider` was intentionally read-only in its initial change (writes/sessions/transactions excluded). Applications now need MongoDB as a writable store for ordinary CUD parity with Knex/IndexedDB, without weakening the existing read-only guarantees. This change is independent of cache sync: `add-mongodb-cache-adapter` writes through the driver inside its own sessions and must not depend on LINQ writable roots.

## What Changes

- Add opt-in writable collection roots (`store()`/`table()`-style `ATable` roots) on `MongoProvider` supporting normalized CUD: insert, update, delete, upsert, plus `deleteFrom`/`mergeFrom` where semantics map cleanly; unsupported shapes reject explicitly before mutation.
- Writable roots require declared stable keys (schema `keyFields` or explicit option, including `_id` mapping) so match/patch/upsert targeting is deterministic; schemaless write targeting rejects explicitly.
- Implement `doExecute`/`executeReturning` over driver CRUD (`insertOne/Many`, `updateOne/Many`, `deleteOne/Many`, bulk/replace upserts) with count/row parity to other providers; BSON values on the write path go through declared codecs/serialization and reject explicitly when unencodable.
- Add session-backed transactions (`beginTransaction`/`beginScopedTransaction`) when the deployment topology supports multi-document transactions (replica set/sharded); on standalone topologies transactions reject explicitly at begin, while single-document writes remain available without a session.
- Preserve all existing read-only behavior and defaults: `from()` roots stay read-only, no provider change closes the caller client, and existing queries/pipelines are unchanged.
- Extend the structural driver surface + `FakeDb` (CRUD, bulk, sessions/transactions shim), add fake and env-gated live tests, and update README/docs-site capability guidance.

Out of scope: cache-sync adapter/push (separate, independent `add-mongodb-cache-adapter` change using driver-level sessions), change-stream watching in the provider, aggregation-pipeline writes (`$out`/`$merge`), cross-database transactions, schema inference.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `provider-mongodb`: Deferred collection roots remain read-only via `from()`, but the provider SHALL additionally expose opt-in writable roots with normalized CUD, returning results, and session transactions where topology supports them — replacing the current blanket “SHALL NOT expose writes/transaction controls” boundary.

## Impact

`packages/mongodb/src/provider.ts`, new writable table/executor modules, `mongo-types.ts` + `fake.ts` structural surface, `provider-options.ts` (key declarations), tests under `packages/mongodb/tests/`, README and docs-site MongoDB pages. No core contract changes expected (`WriteCommand`/`ATable` reused); no changes to Knex/IDB providers. Existing read-only callers are unaffected.

## Entry-point conformance

This change SHALL conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md), proposed by add-provider-entrypoint-separation. MongoDB default entry owns direct query/CRUD. MongoDB/cache-server owns synchronization independently. Direct provider roots and session integration must not re-export or initialize synchronization.
