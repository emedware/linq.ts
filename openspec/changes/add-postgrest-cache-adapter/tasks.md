# Tasks

## Durable execution prerequisite

- [ ] 0.2 Integrate [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md) after add-durable-client-batches. Pass stable batch request IDs and replay tokens through the fetch RPC client. Server RPC commits accepted request receipts with business writes in the same PostgreSQL transaction and replays original results. Keep receipt installation and maintenance in cache-server. Verify closed-browser recovery, concurrent duplicate dispatch, incompatible ID reuse, receipt expiry, and atomic acknowledgement where applicable. Update docs-site and retain explicit recovery-required outcomes.

## 0. Entry-point separation

- [ ] 0.1 Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md) and the design import-boundary mapping. Implement this change’s canonical entries, and verify packed ESM/CJS/types, root-versus-sync isolation, browser dependency graphs, and client-only usage without remote provider instances. Update apps/docs-site and README import examples.

## 1. SQL installation assets

- [ ] 1.1 Author installation SQL assets (companion meta/clock/store/receipts DDL, indexes, PL/pgSQL trigger function + triggers, `cache_describe/pull/push/maintain` RPC functions mirroring Knex PG clock/boundary/retention semantics) with validated identifier rendering from the descriptor. Verify on a scratch PostgreSQL: populated-table backfill covers all rows, repeated installation is idempotent, incompatible keys/missing privileges reject before readiness.
- [ ] 1.2 Implement JS setup helper (`setupPostgrestCacheTracking`) rendering/executing installation via injected SQL runner or returning migration SQL, incl. schema-cache reload guidance; verify rendered SQL snapshot tests and descriptor validation errors match Knex-cache behavior.

## 2. Fetch transport client

- [ ] 2.1 Implement `CacheSyncTransport` client (`PostgrestCacheServer`/factory in `src/cache-*`): describe with capability advertisement, snapshot/incremental pull with page-cursor loop, single-RPC push, maintenance call; reuse neutral fetch/header/abort/typed-error utilities shared with the read provider. Verify stubbed-fetch tests: exact RPC paths/bodies, fresh headers per call, refusal-payload mapping to refused results, reset-required mapping, abort propagation.
- [ ] 2.2 Wire cursor encode/decode/scope asserts (`assertCursorFor` semantics) client- and server-side (store/schema/authGeneration/retentionEpoch/boundary/snapshotToken/pageAfter). Verify tests: cross-scope cursors rejected, paginated bootstrap pages advance only past taken seq.

## 3. RPC semantics verification (live fixture)

- [ ] 3.1 Add live PostgreSQL+PostgREST fixture tests gated on env (pending otherwise, mirroring `cache-pg.test.ts`): external raw-SQL and table-endpoint writes tracked, rollback leaves companion/clock unchanged, concurrent writer vs pull boundary, paginated bootstrap under concurrent writes. Verify suite passes live when fixture env is set.
- [ ] 3.2 Add live push tests: whole-batch conflict refusal (zero mutation incl. companions/receipts), accepted batch canonical rows/mappings/next-cursor safety, desired-state no-ops, lost-response `creationRequestId` retry + incompatible reuse, parent/child temp-ID/FK remap, constraint-error rollback, maintenance expiry + cross-auth cursor rejection. Verify all pass against the fixture; record env-dependent skips otherwise.

## 4. Entry and docs

- [ ] 4.1 Add `@linq.ts/postgrest/cache` client entry plus cache-server server entry (ESM/CJS/types, SQL assets packaged only through the server entry) and verify `pnpm --filter @linq.ts/postgrest build`, package-boundary/publish-fence checks, and README snippet typecheck.
- [ ] 4.2 Update docs-site PostgREST pages/nav/`search.ts` and README: installation SQL + schema reload, grants/RLS (invoker) model, capability matrix, pull/push/maintenance lifecycle, standalone-vs-RPC atomicity notes. Verify `pnpm check:docs`.

## 5. Final integration verification

- [ ] 5.1 Run `pnpm build`, `pnpm typecheck`, focused postgrest + core cache-sync tests plus full `pnpm test`, non-mutating `npx biome check .`, `pnpm check`; verify every new spec scenario and Knex/read-provider regressions, recording env-dependent live checks.
- [ ] 5.2 Run `openspec validate add-postgrest-cache-adapter --strict`; reconcile artifacts with implementation before marking complete.

## Workflow follow-up

- Writable LINQ roots remain the independent `add-postgrest-writable-provider` change; this adapter must not depend on it (only on the read-provider package transport).
- Archive after project review requirements are satisfied.

## Entry-point conformance (add-provider-entrypoint-separation)

- [ ] Verify against the landed shared layout: `@linq.ts/core/cache-sync` (protocol), `@linq.ts/core/cache-http` (browser fetch client), `@linq.ts/core/cache-http-server` (server handlers); provider `cache` = browser client where applicable, `cache-server` = server/setup — no mixed barrels, packed boundary checks per the shared change.
