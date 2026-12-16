# Proposal

## Why

Browser cached stores backed by PostgreSQL-through-PostgREST need bidirectional synchronization with whole-batch atomicity. PostgREST HTTP writes are one transaction per request, so a cache push spanning several requests cannot honor `store-cache-sync` atomicity; the atomic boundary must be a single PostgreSQL transaction inside one RPC function installed server-side.

## What Changes

- Add callable SQL installation (setup function/migration SQL, idempotent) creating companion metadata (`_linq_cache_meta_*`, clock, store, creation receipts), triggers tracking all writers in their own transactions, and PL/pgSQL RPC functions in an exposed schema.
- Add an optional `@linq.ts/postgrest/cache` entry implementing `CacheSyncTransport` client-side over injected fetch: `describe` (capability advertisement), paginated snapshot pull, incremental pull by opaque cursor, and conditional push — each pull/push as single RPC calls so boundary reads, conflict validation, business writes, companion updates, and receipts share one database transaction.
- Push semantics mirror Knex: whole-batch refusal on any conflict with explicit keys and pre-push changes, desired-state no-ops, `creationRequestId` fingerprint/retry recognition (incl. deleted-after-insert), generated-key/FK temp-ID remapping, canonical returned rows, safe next cursor under the per-store clock lock.
- Add retention/maintenance RPC (reclaim tombstones/receipts, advance oldest boundary, expired cursors require reset) callable by host scheduling, plus auth-generation/schema-generation scoping in cursors.
- Snapshot pagination runs server-side at a clock boundary (snapshot token in page cursor) so concurrent writes cannot create gaps; client offset paging over plain tables is explicitly not the cache pull path.

Out of scope: writable LINQ provider roots (`add-postgrest-writable-provider`, independent — this adapter must not depend on it), client-side multi-request push emulation, PostgREST schema-cache/DDL automation beyond documented reload, non-PostgreSQL backends.

## Capabilities

### New Capabilities

- `postgrest-cache-tracking`: PostgreSQL companion metadata + triggers installed via SQL, RPC-transactional pull/push server functions, retention/maintenance, and the fetch-based `CacheSyncTransport` client.

### Modified Capabilities

None — `store-cache-sync` already requires atomic whole-batch push, opaque cursors, and explicit conflicts; this change implements them over RPC. (Capability fields on `describe()` land with the MongoDB adapter change; this adapter populates them when present.)

## Impact

New optional entry in `packages/postgrest` (`src/cache-*`, `./cache` client and `./cache-server` installation exports) depending on `add-postgrest-provider` package landing (transport/headers/errors reused), SQL assets/tests (`packages/postgrest/tests/cache-*`, live PostgreSQL+PostgREST fixture gated on env like PG cache tests), README and docs-site PostgREST/cache guidance. No changes to Knex adapters, IdB client, or wire shapes beyond existing contract.

## Entry-point conformance

This change SHALL conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md), proposed by add-provider-entrypoint-separation. PostgREST/cache owns the fetch RPC client. PostgREST/cache-server owns SQL assets, installation/rendering helpers, and administrative maintenance tooling. Client transport utilities are imported from neutral leaves rather than the direct-provider barrel.

## Durable execution dependency

Depends on add-durable-client-batches and conforms to [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md). Pass stable batch request IDs and replay tokens through the fetch RPC client. Server RPC commits accepted request receipts with business writes in the same PostgreSQL transaction and replays original results. Keep receipt installation and maintenance in cache-server.
