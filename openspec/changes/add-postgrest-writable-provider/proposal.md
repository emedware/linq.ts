# Proposal

## Why

The initial PostgREST provider (`add-postgrest-provider`) is read-only by design. Applications that use PostgREST as their API tier also need ordinary writable CRUD through the same deferred LINQ surface, with the same explicit HTTP boundaries — without weakening the read-only provider's guarantees or faking cross-request transactions PostgREST cannot provide.

## What Changes

- Add opt-in writable roots (`store()`/`table()`-style) on `PostgrestProvider` executing normalized CUD via PostgREST table endpoints: insert (single + bulk array), update/patch, delete, and upsert (`resolution=merge-duplicates` + `on_conflict`), with `return=representation` returning results where supported.
- Writable roots require declared stable keys (unique pagination keys already required for reads) so targeted update/delete/upsert matching is deterministic; unkeyed whole-resource writes reject explicitly before any request, alongside shared whole-table write guards.
- `executeReturning` maps to representation responses; counts derive from returned representations/Content-Range where available and reject explicitly where a count cannot be proven.
- Transactions: PostgREST has no cross-request transactions (each HTTP request is its own database transaction). `beginTransaction`/`beginScopedTransaction` SHALL reject explicitly at begin in this change; single-request bulk writes remain atomic within that request (PostgreSQL statement/request transaction), and multi-request atomic batches are documented as unsupported rather than simulated. Buffered multi-operation execution defers to the cache adapter's RPC design.
- Preserve all read behavior: `from()` roots stay read-only, composition/inspection send no requests, injected-fetch/header ownership and typed HTTP errors are reused for writes, caller row objects are never mutated.
- `deleteFrom`/`mergeFrom` supported only where predicate/source mapping to a single PostgREST request is well-defined; otherwise explicit rejection before I/O.

Out of scope: cache synchronization (separate `add-postgrest-cache-adapter` change), RPC function invocation as a LINQ surface, resource embedding writes, cross-request transaction emulation, schema/DDL management.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `provider-postgrest`: Deferred roots remain read-only via `from()`, but the provider SHALL additionally expose opt-in writable roots with normalized CUD and representation returning — replacing the current blanket “writable roots and transaction APIs SHALL NOT be exposed” boundary with explicit per-request atomicity limits.

## Impact

`packages/postgrest` (new writable table/executor modules, write-request compilation, header/body handling), tests (stubbed-fetch unit + live PostgREST fixture), README and docs-site PostgREST pages. Depends on `add-postgrest-provider` landing first (same package). No changes to Knex/IDB/Mongo providers, core contracts, or the cache-sync wire format.

## Entry-point conformance

This change SHALL conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md), proposed by add-provider-entrypoint-separation. PostgREST default entry owns direct query/CRUD. PostgREST/cache owns fetch synchronization and cache-server owns installation assets. Extract reusable HTTP utilities into neutral leaves so either public client can load alone.
