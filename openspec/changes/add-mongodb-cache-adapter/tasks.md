# Tasks

## Durable execution prerequisite

- [ ] 0.2 Integrate [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md) after add-durable-client-batches. Advertise replay capability only on topologies where accepted business writes and request receipts share one multi-document transaction. Retain original terminal outcomes and reject expired replay epochs. Standalone or unsupported deployments remain explicit reconciliation-required. Verify closed-browser recovery, concurrent duplicate dispatch, incompatible ID reuse, receipt expiry, and atomic acknowledgement where applicable. Update docs-site and retain explicit recovery-required outcomes.

## 0. Entry-point separation

- [ ] 0.1 Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md) and the design import-boundary mapping. Implement this change’s canonical entries, and verify packed ESM/CJS/types, root-versus-sync isolation, browser dependency graphs, and client-only usage without remote provider instances. Update apps/docs-site and README import examples.

## 1. Contract and compaction types

- [ ] 1.1 Add optional capability fields to `CacheSyncDescribeResult` in `packages/core/src/cache-sync.ts` (pull/push/incremental/pagination), defaulting absent fields to fully capable. Verify existing Knex cache tests still pass unchanged and protocol validation accepts old/new shapes.
- [ ] 1.2 Extend `packages/mongodb/src/mongo-types.ts` structural surface (`find`, watch, CRUD/bulk, sessions/transactions, index creation) without making `MongoProvider` writable; extend `FakeDb` with watch/find/CRUD/session-transaction shims. Verify provider read-only tests still pass and fake parity helpers compile.

## 2. Mongo cache setup and bidirectional server

- [ ] 2.1 Implement setup/capability probe (`packages/mongodb/src/cache-setup.ts`): validate stable keys, probe transaction/change-stream topology support, create companion collections/indexes (including creation-receipt uniqueness), backfill existing keys, advertise cacheable only after success. Verify fake tests: populated collections covered, invalid keys reject before cacheable, repeated setup idempotent, standalone probe yields snapshot/pull-only capabilities.
- [ ] 2.2 Implement `MongoCacheServer` pull path (`describe` with live capability advertisement, snapshot bootstrap + pagination, incremental via change streams with seq/resume-token cursors, expired-cursor reset) and `maintain()` retention. Verify fake tests: paginated bootstrap under concurrent writes, incremental after snapshot incl. deletes, maintenance expires old cursors, snapshot-only labeling on standalone fake.
- [ ] 2.3 Implement transactional conditional push (session + transaction: boundary lock/read, conflict validation, ordered FK-aware writes, companion + receipt updates in-transaction, commit/abort as one) with desired-state no-ops, mappings/canonical rows, and `creationRequestId` retry/fingerprint rules; standalone topologies reject before mutation with `describe()` reporting `push: false`. Verify fake tests: accepted batch atomic commit, one-conflict whole-batch refusal with zero mutation, lost-response retry + incompatible reuse, parent/child temp-ID remap, standalone push refusal leaving collections unchanged.
- [ ] 2.4 Implement BSON serialization boundaries via declared codecs/fieldSerialization for both directions. Verify tests: ObjectId/Date/Long keys and values round-trip on pull and push, unencodable values reject with context before mutation or cursor advancement.

## 3. Entry, live tests, and docs

- [ ] 3.1 Add `@linq.ts/mongodb/cache-server` optional entry (`src/cache-entry.ts`, package exports ESM/CJS/types) re-exporting setup/server/maintenance; verify `pnpm --filter @linq.ts/mongodb build`, packed checks (`check:publish` fence), and README snippet typecheck.
- [ ] 3.2 Add live-server tests gated on `MONGO_CONNECTION_STRING` (standalone snapshot pull + push refusal; replica-set incremental pull and transactional push incl. concurrent writers when env topology supports it), mirroring `cache-pg.test.ts` pending pattern. Verify suite reports pending (not failing) without env.
- [ ] 3.3 Update docs-site MongoDB pages/nav/`search.ts` and package README for setup, capability matrix (bidirectional on replica set, pull-only snapshot on standalone), retention/maintenance scheduling. Verify `pnpm check:docs`.

## 4. Final integration verification

- [ ] 4.1 Run `pnpm build`, `pnpm typecheck`, focused mongodb + core cache-sync tests and full `pnpm test`, non-mutating `npx biome check .`, `pnpm check`; verify every new spec scenario and read-only provider regressions, recording env-dependent live checks.
- [ ] 4.2 Run `openspec validate add-mongodb-cache-adapter --strict`; reconcile artifacts with implementation before marking complete.

## Workflow follow-up

- Writable `MongoProvider` LINQ roots remain the independent `add-mongodb-writable-provider` change; this adapter must not depend on it.
- Archive after project review requirements are satisfied.

## Entry-point conformance (add-provider-entrypoint-separation)

- [ ] Verify against the landed shared layout: `@linq.ts/core/cache-sync` (protocol), `@linq.ts/core/cache-http` (browser fetch client), `@linq.ts/core/cache-http-server` (server handlers); provider `cache` = browser client where applicable, `cache-server` = server/setup — no mixed barrels, packed boundary checks per the shared change.
