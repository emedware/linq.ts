# Design

## Context

See proposal.md and the `provider-postgrest` spec delta in `add-postgrest-provider`. The read provider owns deferred roots, HTTP filter compilation, paged reads, injected fetch/headers, and typed errors. Core `WriteCommand` kinds and provider writable shapes mirror Knex `KnexTable`/`doExecute` and IDB `IndexedDbTable`. PostgREST facts that shape this design: each HTTP request runs in its own PostgreSQL transaction (no cross-request transaction handle, no session pinning); bulk insert is a single array request; writes support `Prefer: return=representation`, `resolution=merge-duplicates` with `on_conflict` for upserts; RPC functions exist but are explicitly out of scope here.

## Goals / Non-Goals

Add opt-in writable roots with honest per-request atomicity and cross-provider CUD parity, leaving every read path unchanged.

**Non-Goals:** cross-request transactions or buffered multi-request batches, cache sync/RPC push (separate adapter change), embedding writes, DDL/schema management, retrying failed writes automatically.

## Decisions

### Opt-in writable roots beside read-only `from()`

Add `store(resource)` returning `PostgrestTable extends ATable<Entry, string>`; `from()` keeps returning the read-only queryable. `declare table: never`-style read-only root typing is lifted only for the writable root type, mirroring the Mongo writable shape.

### One command = one request

- insert: `POST /<resource>` with array (or object) body, `Prefer: return=representation` when returning/count needed.
- update: `PATCH /<resource>?<key filters>` with patch body from the normalized command (compiled through existing scalar/`$literal` filter machinery, grammar-escaped then URL-encoded like reads).
- delete: `DELETE /<resource>?<key filters>`; returning delete needs pre-read snapshots by key (documented extra GET) or rejects returning where pre-image cannot be obtained.
- upsert: `POST` with `Prefer: resolution=merge-duplicates` and `on_conflict=<declared keys>`; whole-row replace semantics per PostgREST upsert.
- deleteFrom/mergeFrom: only when predicate/source compiles to the same key-filter subset as reads and maps to one request; otherwise explicit rejection before I/O (no client-side scan-then-write loops).
All commands pass `assertWriteAllowed` + owner checks first. Declared stable keys (existing unique pagination keys) are mandatory for targeted writes.

### Counts and returning honesty

Prefer representation array length for affected counts. Where `return=representation` is unavailable/denied by role config, count mode rejects explicitly instead of estimating from `Content-Range` on writes. Returning delete snapshots are taken by key-filtered GET immediately before the DELETE, within the same logical command (separate requests — documented non-atomic pre-read; the delete itself remains one request).

### Transactions reject at begin

`beginTransaction`/`beginScopedTransaction` reject immediately with a per-request-atomicity message. Rationale: HTTP is stateless here; any buffering that issues requests sequentially on commit would silently lose atomicity and could interleave with other writers. The supported atomic-multi-operation path is a single server-side RPC transaction (cache adapter change), not provider emulation.

### Errors, headers, cancellation

Reuse read transport: fresh headers per execution, abort signal forwarding, typed HTTP errors preserving status + PostgREST error code/message/details, credentials never in inspection (`toRequestPlan` extended with write intent, still secret-free). Failed writes are never auto-retried (non-idempotent POSTs), matching the read provider's no-auto-retry stance.

## Risks / Trade-offs

- Users expecting Knex-style transactions → explicit begin-rejection + docs pointing to per-request atomicity and the cache RPC path for batches.
- Representation denied by server config/RLS → explicit count/returning errors rather than fabricated counts.
- Partial visibility between pre-read and delete for returning deletes → documented; deletion itself is atomic per request.

## Migration Plan

Additive on top of `add-postgrest-provider` (same package, lands after it): read-only callers unchanged, no server DDL required (existing table privileges govern writes). Rollback: stop exposing `store()` roots; no data migration.

## Import boundaries

Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md). PostgREST default entry owns direct query/CRUD. PostgREST/cache owns fetch synchronization and cache-server owns installation assets. Extract reusable HTTP utilities into neutral leaves so either public client can load alone.

Verify packed ESM/CJS loading, declaration isolation, and browser module graphs. Browser client entries exclude remote LINQ implementations, query compilers, drivers, and server setup/assets. Driver-backed server entries may use their driver without depending on direct provider classes. Shared low-level transport code remains reusable. The shared separation change owns common boundary tooling and canonical Knex migration. This change owns its concrete entry implementation and checks.
