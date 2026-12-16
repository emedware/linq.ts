# Tasks

## 0. Entry-point separation

- [ ] 0.1 Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md) and the design import-boundary mapping. Implement this change’s canonical entries, and verify packed ESM/CJS/types, root-versus-sync isolation, browser dependency graphs, and client-only usage without remote provider instances. Update apps/docs-site and README import examples.

## 1. Driver surface and fake substrate

- [ ] 1.1 Extend `mongo-types.ts` structural types (CRUD/bulk/findOne, optional session factory) and `FakeDb` (CRUD/bulk semantics, transactional snapshot shim, standalone topology flag). Verify existing read-only provider tests pass unchanged and fake compiles under the extended surface.
- [ ] 1.2 Add key declaration to collection schema options (`keyFields` incl. `_id` mapping) with validation (existence not required at declaration; writable use requires declaration). Verify unit tests: undeclared-key writable root rejects explicitly, declared keys incl. composite/`_id` accepted.

## 2. Writable roots and CUD execution

- [ ] 2.1 Implement `MongoTable extends ATable` + `store()` root and `doExecute` for insert/update/delete/upsert (compiled matches via existing scalar/`$literal` machinery, whole-table guards, owner checks, caller-doc cloning). Verify fake tests: insert-then-read round-trip, keyed update/delete counts, unmatched zero-effect, whole-table guard parity, cross-context target rejection.
- [ ] 2.2 Implement `deleteFrom`/`mergeFrom` mappings with explicit pre-mutation rejection for unmappable predicates/sources, plus returning-rows semantics (insert post-read, update post-image, delete pre-image). Verify fake tests per spec scenarios incl. returning snapshots and unencodable-value rejection with context.
- [ ] 2.3 Implement BSON write encoding via declared codecs/serializations (define encode contract or restrict to driver-native passthrough). Verify tests: ObjectId/Date/Long values round-trip on write+read, unsafe numeric/exotic values reject before commands.

## 3. Session transactions

- [ ] 3.1 Implement topology probe + `beginTransaction`/`beginScopedTransaction` with commit/rollback/session lifecycle (caller client never closed), rejecting explicitly at begin on standalone. Verify fake tests: cross-collection commit visibility, rollback discards, standalone rejects transactions while single-doc writes succeed.
- [ ] 3.2 Route transactional reads/writes/returning through the session and surface retryable transaction errors without silent auto-retry. Verify fake tests: read-your-writes inside transaction, scoped-target ownership rejection, error propagation leaves pre-transaction state intact on abort.

## 4. Live tests, entry, and docs

- [ ] 4.1 Add live tests gated on `MONGO_CONNECTION_STRING` (standalone write paths + explicit transaction rejection unconditional in fixture; replica-set transaction commit/rollback when env topology supports it, pending otherwise). Verify suite passes live when set and reports pending/not-failing when unset.
- [ ] 4.2 Export writable surface from package index (`MongoTable`, options/types) without changing `from()`; verify `pnpm --filter @linq.ts/mongodb build`, README snippet typecheck, and publish fence checks.
- [ ] 4.3 Update README + docs-site MongoDB pages/nav/`search.ts` (writable roots, key declarations, transaction topology prerequisites, capability matrix). Verify `pnpm check:docs`.

## 5. Final integration verification

- [ ] 5.1 Run `pnpm build`, `pnpm typecheck`, focused mongodb tests plus full `pnpm test`, non-mutating `npx biome check .`, `pnpm check`; verify every new spec scenario and read-only regressions, recording env-dependent live checks.
- [ ] 5.2 Run `openspec validate add-mongodb-writable-provider --strict`; reconcile artifacts with implementation before marking complete.

## Workflow follow-up

- `add-mongodb-cache-adapter` is independent (driver-level sessions); do not add a dependency from either change to the other.
- Archive after project review requirements are satisfied.

## Entry-point conformance (add-provider-entrypoint-separation)

- [ ] Verify against the landed shared layout: `@linq.ts/core/cache-sync` (protocol), `@linq.ts/core/cache-http` (browser fetch client), `@linq.ts/core/cache-http-server` (server handlers); provider `cache` = browser client where applicable, `cache-server` = server/setup — no mixed barrels, packed boundary checks per the shared change.
