# Tasks

## Durable execution prerequisite

- [ ] 0.2 Integrate [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md) after add-durable-client-batches. Extend the request receipts and replay validity introduced by add-durable-client-batches to MySQL/MariaDB within the existing transactional cache-server boundary. Verify duplicate dispatch and lost-acknowledgement recovery alongside ordinary batch behavior. Verify closed-browser recovery, concurrent duplicate dispatch, incompatible ID reuse, receipt expiry, and atomic acknowledgement where applicable. Update docs-site and retain explicit recovery-required outcomes.

## 0. Entry-point separation

- [ ] 0.1 Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md) and the design import-boundary mapping. Implement this change’s canonical entries, and verify packed ESM/CJS/types, root-versus-sync isolation, browser dependency graphs, and client-only usage without remote provider instances. Update apps/docs-site and README import examples.

## 1. Dialect detection and inspection

- [ ] 1.1 Add `'mysql'` to `CacheDialect` and `cacheDialect()` (`mysql`/`mysql2`/`mariadb`), updating the unsupported-dialect message; update the existing mysql-unsupported assertion in `packages/knex/tests/cache.test.ts` to a still-unsupported dialect. Verify unit tests for detection plus sqlite/pg regressions unchanged.
- [ ] 1.2 Implement MySQL `columnInfo`/`foreignKeys` via `information_schema` and `AUTO_INCREMENT` generated-key validation (single PK column only, explicit rejection otherwise), plus non-InnoDB/privilege preflight. Verify offline stubbed-knex tests for inspection, PK mismatch, bad generated key, and declared-FK override.

## 2. Setup, triggers, and server paths

- [ ] 2.1 Implement MySQL companion DDL (InnoDB, backtick quoting, BIGINT seq, TINYINT deleted, VARCHAR ids) and clock/store/receipt tables in `setupCacheTracking`; keep sqlite/pg DDL byte-identical. Verify DDL snapshot tests and idempotent repeated setup against live MySQL (task 3.1) / stubbed assertions offline.
- [ ] 2.2 Implement MySQL triggers (per-event triggers + per-table procedure advancing the clock under `FOR UPDATE`, `ON DUPLICATE KEY UPDATE` companion upserts) and bootstrap under clock-row lock. Verify rollback parity and external-write tracking in live tests (3.1); if trigger-context `FOR UPDATE` fails under REPEATABLE READ, switch to the documented `GET_LOCK` fallback and re-verify.
- [ ] 2.3 Extend `KnexCacheServer` for MySQL: clock row lock in `lockClock`, mysql2 result-shape normalization, `ON DUPLICATE KEY` push upserts, BIGINT/serialization handling. Verify live tests: whole-batch conflict (zero writes), desired-state no-ops, FK/temp-ID remap, `creationRequestId` retry + incompatible reuse, maintenance cursor expiry, concurrent raw writer vs push.

## 3. Live tests and docs

- [ ] 3.1 Add `packages/knex/tests/cache-mysql.test.ts` gated on `MYSQL_CONNECTION_STRING` (one pending test when unset, mirroring `cache-pg.test.ts`), pinning MySQL 8 / MariaDB 11 baseline; add `mysql2` devDependency if the test harness needs it. Verify suite passes live when env is set and reports pending otherwise.
- [ ] 3.2 Update `packages/knex/README.md` cache section and docs-site Knex/cache pages (supported dialects, InnoDB + TRIGGER privilege prerequisites, BIGINT serialization note, setup/maintenance examples). Verify `pnpm check:docs`.

## 4. Final integration verification

- [ ] 4.1 Run `pnpm build`, `pnpm typecheck`, focused knex cache suites plus full `pnpm test`, non-mutating `npx biome check .`, `pnpm check`; verify every new MySQL scenario and sqlite/pg cache regressions, recording env-dependent live checks.
- [ ] 4.2 Run `openspec validate add-mysql-cache-dialect --strict`; reconcile artifacts with implementation before marking complete.

## Workflow follow-up

- Archive after project review requirements are satisfied.

## Entry-point conformance (add-provider-entrypoint-separation)

- [ ] Verify against the landed shared layout: `@linq.ts/core/cache-sync` (protocol), `@linq.ts/core/cache-http` (browser fetch client), `@linq.ts/core/cache-http-server` (server handlers); provider `cache` = browser client where applicable, `cache-server` = server/setup — no mixed barrels, packed boundary checks per the shared change.
