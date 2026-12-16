# Tasks

## 1. Contracts and optional entries

- [x] 1.1 Add serializable descriptors, opaque cursor, pull/push outcomes, conflict, retention, schema, identity and foreign-key contracts in an optional core entry. Verify type inference, protocol round-tripping, invalid input rejection, and no default-bundle dependency.
- [x] 1.2 Add optional idb/cache and knex/cache build/export entries. Verify ESM/CJS/types and packed import isolation. Document the proposed public setup, cached-store, POV, and resolution APIs with executable examples.

## 2. IndexedDB atomic persistence

- [x] 2.1 Refactor IndexedDB command execution to accept shared native transactions across declared stores. Verify native-completion success, rollback after a late failure, read-your-writes, scope errors, and existing single-store regressions.
- [x] 2.2 Add partition schema for rows, pending changes, generations, temporary IDs, request IDs, cursors, and snapshot staging. Verify atomic row/journal persistence, abort consistency, reload recovery, and unique negative IDs across tabs. Document localStorage's optional preference role.
- [x] 2.3 Integrate cached table execution through existing normalized CUD dispatch and ownership. Verify fluent, verbs, runtime lq, compiled lq, returning writes, bulk predicates and source-driven commands produce equivalent local state and concrete pending changes. Verify insert/delete cancellation and transaction rollback.

## 3. SQL tracking installation

- [x] 3.1 Implement SQLite setup, stable/composite key validation, declared/discovered foreign keys, companion schema, triggers, and bootstrap. Verify repeated setup, pre-existing rows, external insert/update/delete, rollback, and setup during concurrent writes.
- [x] 3.2 Implement equivalent PostgreSQL installation and transactional clock locking. Verify real concurrent connections, trigger execution from raw SQL, rollback, lock ordering, and unsupported dialect errors.
- [x] 3.3 Add describe/capability metadata and setup documentation with runnable TypeScript migration examples. Verify generation changes, incompatible keys, and cacheability advertised only after successful installation.

## 4. Server synchronization

- [x] 4.1 Implement safe full/incremental pulls and paginated snapshots using transactional boundaries. Verify a transaction crossing the pull boundary, concurrent bootstrap writes, deleted keys, and unrelated changes around cursor advancement on SQLite and PostgreSQL.
- [x] 4.2 Implement whole-batch conflict validation and atomic push. Verify one conflict causes zero writes, desired-state update/delete no-ops, constraint rollback, canonical returned values, physical counts, explicit conflict keys, and pre-push change responses.
- [x] 4.3 Implement negative-ID mapping, FK dependency ordering, creationRequestId uniqueness and retry recognition. Verify parent/child remapping, concurrent duplicate requests, incompatible request reuse, lost response, deletion after insertion, and supported cyclic dependencies or explicit preflight rejection.
- [x] 4.4 Implement server retention configuration and callable maintenance. Verify cursor/retry-horizon invalidation, reclamation boundaries, repeat invocation, and expired insertion receipt handling. Document scheduling and recovery behavior.
- [x] 4.5 Integrate authenticated namespace and authorization-generation hooks. Verify cross-POV cursor rejection, changed visibility reset, and current authorization on all reads/writes. Document host responsibilities.

## 5. Browser reconciliation and coordination

- [x] 5.1 Implement explicit pull, push, and sync with staged candidate state. Verify conflicted pulls retain candidate cursors and remote values only in RAM, keep the durable cursor unchanged, block push, and rediscover conflicts after reload.
- [x] 5.2 Implement explicit accept-remote, keep-local, and replacement resolution. Verify repeated remote conflicts, delete/update collisions, local edits during conflict review, and atomic publication of acknowledged cursor and reconciled rows.
- [x] 5.3 Implement cross-tab synchronization coordination and POV switching. Verify crash recovery, in-flight responses during POV changes, concurrent local generations, and another tab cannot bypass unresolved conflicts.
- [x] 5.4 Apply canonical server results and ID/FK mappings atomically while preserving newer pending generations. Verify lost acknowledgement retries, local edits after submission, and transaction abort during acknowledgement.
- [x] 5.5 Implement expired-cursor and schema-generation full re-download with staging. Verify interrupted downloads preserve the active cache, pending changes survive, and incompatible edits require explicit resolution. Document the recovery APIs.

## 6. Transport and end-to-end usage

- [x] 6.1 Add injected fetch client and framework-neutral authenticated server handlers plus a runnable HTTP example. Verify serialization, errors, pagination, disconnect/retry, and creationRequestId reuse through real request boundaries.
- [x] 6.2 Extend browser fixtures with two-tab POV scenarios, offline related writes, refused batches, conflict resolution, reload, and recovery. Verify against native Chromium and SQL-backed synchronization rather than only fake-indexeddb.
- [x] 6.3 Update apps/docs-site routes, navigation, snippets, and provider guidance for the complete lifecycle. Verify executable examples and documentation checks, including explicit conflict policies and setup/maintenance operations.

## 7. Final integration verification

- [x] 7.1 Run pnpm build, pnpm typecheck, pnpm test, and focused live PostgreSQL concurrency tests. Verify every new spec scenario and existing query/write regressions, recording any environment-dependent checks.
- [x] 7.2 Run non-mutating Biome check, pnpm check, packed consumer checks, and native browser verification. Verify optional entry boundaries and complete the applicable release checks.
- [x] 7.3 Run docs-site checks/build, review all changed behavior against apps/docs-site, and run openspec validate add-browser-cached-store --strict. Verify all examples and reconcile artifacts with implementation before marking tasks complete.

## Workflow follow-up

- Add an optional automatic-sync-on-reconnect module in a later change.
- Add MongoDB and other server synchronization adapters in later changes.

## Verification notes (environment-dependent)

- 3.2/7.1 live PostgreSQL checks run only when `PG_CONNECTION_STRING` is set (`packages/knex/tests/cache-pg.test.ts`); the suite reports one pending test otherwise. SQLite coverage is unconditional.
- 6.2's native-Chromium fixture exercises the cached store against an in-page transport implementing the same contract (the SQL-backed end-to-end coverage lives in `packages/idb/tests/cache-store.test.ts`); packed-fixture Chromium checks pass via `pnpm check:browser` / refresh.
