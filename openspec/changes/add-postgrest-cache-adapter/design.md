# Design

## Context

See proposal.md and the `postgrest-cache-tracking` delta. Established shapes: Knex PG tracking (`cache-setup.ts`/`cache-server.ts` — companion meta, clock row `FOR UPDATE`, triggers via PL/pgSQL function, receipts with fingerprints, seq boundaries in opaque cursors) and the `CacheSyncTransport` contract. PostgREST constraints: one database transaction per HTTP request; `/rpc/<fn>` POST calls PL/pgSQL functions inside that transaction under the caller's role; plain table endpoints cannot span operations atomically; functions must live in an exposed schema and PostgREST's schema cache must reload after DDL.

## Goals / Non-Goals

Bidirectional cache sync whose atomicity unit is exactly one RPC call = one PostgreSQL transaction, reusing Knex PG semantics server-side and the read provider's fetch/header/error transport client-side.

**Non-Goals:** multi-request client push emulation, writable LINQ roots (independent change), security-definer privilege escalation by default, automatic schema-cache reload beyond documented `NOTIFY pgrst, 'reload schema'`, non-PG backends.

## Decisions

### Server logic lives in PL/pgSQL RPC functions

Installation creates (in a dedicated exposed schema, name configurable): clock advance helper, per-table trigger function (mirroring Knex PG: `SELECT ... FOR UPDATE` clock row, assign seq, upsert companion), and RPCs `cache_describe`, `cache_pull`, `cache_push`, `cache_maintain` implemented as PL/pgSQL functions taking `jsonb` arguments (cursor, changes array, options) and returning `jsonb`/`SETOF` rows shaped to the transport contract. Because a function call runs inside the request transaction, any raised exception (conflict refusal via typed error payload, constraint failure) aborts business writes, companion updates, and receipts together — no client-side compensation needed. Conflict refusals return structured payloads (PostgREST surfaces function errors with SQLSTATE/message; client maps the adapter's refusal code to `CacheSyncPushResult` refused form, preserving pre-push changes and conflict keys in the payload).

### Clock, boundaries, pagination

Reuse the Knex PG model verbatim server-side: `_linq_cache_clock` row locked `FOR UPDATE` at pull/push boundaries, seq assigned by triggers in writers' transactions, cursors encode `{storeId, schemaGeneration, authGeneration, retentionEpoch, boundary, snapshotToken?, pageAfter?}`. Pull RPC takes boundary under lock, then pages companion rows `seq IN (pageAfter, boundary]` newest-wins, joining live rows — page cursor advances only past taken seq (Knex semantics). Retention floor check identical: boundary below floor ⇒ reset-required error payload.

### Push algorithm (inside RPC transaction)

Lock clock row → read store retention/schema → decode reference cursor (scope asserts) → compute changes since boundary (pre-push) → creation-receipt lookups (fingerprint compare; incompatible reuse = refusal) → ordered concurrent conflict validation (desired-state no-ops separated) → apply FK-ordered inserts with temp-key mapping, updates, deletes (`orderCacheSyncChanges` rules mirrored in SQL generation) → write receipts + companion via the same trigger path (adapter-supplied `creationRequestId` attached in-transaction) → return `{acceptedRows, mappings, affected, noOps, nextCursor}`. Any refusal raises before commit; PostgreSQL rolls back everything.

### Client transport

`PostgrestCacheServer`/factory in `@linq.ts/postgrest/cache` implements `CacheSyncTransport` with injected fetch + header supplier (shared neutral HTTP utilities and caller-owned authentication): `describe`→`cache_describe`, `pull`→`cache_pull` (page loop client-side only over RPC pages, cursor-bound), `push`→one `cache_push` POST with the full batch. HTTP/PostgREST errors map to typed transport errors; refusal payloads map to refused results (never thrown as generic HTTP errors). Abort signals honored; no auto-retry of push (lost-response safety comes from `creationRequestId` receipts).

### Authorization model

Functions are `SECURITY INVOKER` by default so RLS/grants of the caller's role apply to business and companion tables; installation docs require explicit grants on companion/RPC objects per role. `authGeneration` is server-configured (like Knex options) and bound into cursors; mismatch ⇒ reset-required. Schema-cache reload is a documented installation step (`NOTIFY pgrst, 'reload schema'` issued by setup SQL where permitted, else operator action).

### Setup delivery

Ship SQL through the cache-server server entry as package assets plus a JS `setupPostgrestCacheTracking(fetch-or-sqlRunner, descriptor)` helper that renders validated DDL (identifiers validated like Knex `assertCacheIdentifier`, descriptor validated via core) — hosts execute via their migration tooling or the helper's injected runner. Idempotent (`IF NOT EXISTS`, `CREATE OR REPLACE`), cacheable advertised only via successful `cache_describe` post-install probe.

## Risks / Trade-offs

- Function error payloads through PostgREST are lossy → refusal data encoded in error detail/hint + dedicated refusal result mode chosen during implementation with live-fixture tests pinning the mapping.
- PL/pgSQL logic duplicates Knex server logic → accepted: different runtime (in-DB vs Node), shared contract/tests scenarios mirrored; drift guarded by scenario-parity tests.
- Exposed-schema/RPC surface widens API → invoker security + grants documented; installation is opt-in per database.

## Migration Plan

Additive optional entry after `add-postgrest-provider`: hosts run installation SQL, reload schema cache, point `BrowserCachedStore` transport at the client. Rollback: stop serving, drop functions/companion schema (business data untouched). No Knex/IdB/Mongo changes.

## Import boundaries

Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md). PostgREST/cache owns the fetch RPC client. PostgREST/cache-server owns SQL assets, installation/rendering helpers, and administrative maintenance tooling. Client transport utilities are imported from neutral leaves rather than the direct-provider barrel.

Verify packed ESM/CJS loading, declaration isolation, and browser module graphs. Browser client entries exclude remote LINQ implementations, query compilers, drivers, and server setup/assets. Driver-backed server entries may use their driver without depending on direct provider classes. Shared low-level transport code remains reusable. The shared separation change owns common boundary tooling and canonical Knex migration. This change owns its concrete entry implementation and checks.

## Durable submission integration

Use [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md) as the recovery contract. Pass stable batch request IDs and replay tokens through the fetch RPC client. Server RPC commits accepted request receipts with business writes in the same PostgreSQL transaction and replays original results. Keep receipt installation and maintenance in cache-server.

Freeze submitted operations before dispatch and preserve later edits separately. A deliberate revised operation gets a new ID after the earlier outcome is reconciled. Existing no-blind-retry rules continue to apply to unsupported or uncertain operations, while negotiated replay sends the unchanged journaled request. Expired receipts require explicit reconciliation.
