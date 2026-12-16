# Design

## Context

See proposal.md and `specs/knex-cache-tracking/spec.md` (main spec). Existing implementation: `cacheDialect()` accepts sqlite/pg only; `inspectCacheSchema` uses `PRAGMA` (sqlite) or `information_schema` (pg); DDL/triggers branch `dialect === 'pg' ? triggerPg : triggerSqlite`; clock advance uses `RETURNING` on pg; server `lockClock` does `SELECT ... FOR UPDATE` only for pg. MySQL needs the pg-style information_schema + row-lock shape with MySQL syntax differences.

## Goals / Non-Goals

Add MySQL/MariaDB dialect parity for setup, tracking, pull/push, and maintenance without touching SQLite/PG behavior or the sync contract.

**Non-Goals:** other dialects, non-InnoDB engines, `GET_LOCK`-based advisory locking (row lock suffices), MariaDB-only features.

## Decisions

### Dialect detection

`'mysql' | 'mysql2' | 'mariadb'` → `CacheDialect 'mysql'`; error message lists `sqlite3, pg, mysql`. Existing test asserting mysql-unsupported is updated to use a still-unsupported dialect (e.g. `mssql`).

### Inspection via information_schema

Columns/PK from `information_schema.COLUMNS` + `TABLE_CONSTRAINTS`/`KEY_COLUMN_USAGE` (or `SHOW KEYS`/`SHOW CREATE TABLE` fallback where information_schema shape differs between MySQL 5.7/8 and MariaDB — implementation pins tested versions). Generated key check: `EXTRA LIKE '%auto_increment%'` on the single-column PK (and reject non-PK auto_increment explicitly). FK discovery from `information_schema.KEY_COLUMN_USAGE`/`REFERENTIAL_CONSTRAINTS`, same declared-overrides-discovered rule as other dialects.

### DDL and types

Backtick identifier quoting (identifiers still validated by existing `assertCacheIdentifier`). Companion tables `ENGINE=InnoDB`: key columns typed BIGINT/INT/VARCHAR per `fieldSerialization` and source column types (unsigned handling via serialization kind), `seq BIGINT NOT NULL`, `deleted TINYINT(1) NOT NULL DEFAULT 0`, `creation_request_id VARCHAR(191)`, namespace/fingerprint `VARCHAR(191)`/`TEXT`. Clock/store tables same pattern. `CREATE TABLE IF NOT EXISTS` retained for idempotency.

### Triggers

One `BEFORE INSERT/UPDATE/DELETE` trigger per table (MySQL has no `OR` multi-event triggers; emit three triggers or one per event sharing a stored procedure — prefer three thin triggers calling a per-table procedure to mirror PG function reuse). Procedure: `SELECT seq ... FOR UPDATE` on clock row, `UPDATE ... SET seq = seq + 1`, capture `LAST_INSERT_ID`/row value via `SET @v = (SELECT seq ...)`, then `INSERT ... ON DUPLICATE KEY UPDATE seq = VALUES(seq), deleted = VALUES(deleted)`. Trigger bodies participate in the writer's transaction (InnoDB), satisfying rollback parity. Caveat recorded: `FOR UPDATE` inside trigger on the clock row — verify behavior under `REPEATABLE READ` in live tests; fallback is `GET_LOCK(store_id)` advisory lock if row locking from trigger context proves problematic (decision point during implementation, with tests pinning whichever is chosen).

### Server lockClock/pull/push

For mysql: `SELECT 1 FROM _linq_cache_clock WHERE store_id = ? FOR UPDATE` inside the transaction (same as pg), InnoDB default isolation assumed; deadlock/lock-wait errors surface as retryable execution failures (existing contract behavior). Upserts use `ON DUPLICATE KEY UPDATE`; `changesSince` deleted checks accept `0/1/'1'` (existing code already tolerant). Result-shape normalization: mysql2 `raw()` returns `[rows, fields]` for SELECT — normalize in the same helper style as `pgRows`.

### Testing strategy

Offline: inspection/DDL-generation unit tests with stubbed knex (dialect detection, generated-key validation, trigger SQL snapshots). Live: `cache-mysql.test.ts` gated on `MYSQL_CONNECTION_STRING` (pending otherwise, mirroring `cache-pg.test.ts`), covering setup idempotency, external raw-SQL tracking + rollback, concurrent writers/lock ordering, whole-batch push + FK remap + creation retry, maintenance expiry. CI/local MariaDB or MySQL 8 documented in README; SQLite suite remains the unconditional regression net.

## Risks / Trade-offs

- MySQL version differences (8.0 vs MariaDB 10.x vs 5.7 EOL) → pin tested baseline (MySQL 8 + MariaDB 11) in README/tests; reject untested majors only if behavior diverges.
- Trigger + `FOR UPDATE` interaction under REPEATABLE READ → live concurrency test is the gate; advisory-lock fallback pre-designed.
- `BIGINT` precision in JS → seq/keys beyond `Number.MAX_SAFE_INTEGER` require `fieldSerialization: 'string'`; document and reject unsafe generated-key ranges explicitly rather than rounding.

## Migration Plan

Additive dialect: existing sqlite/pg deployments/setup outputs unchanged. MySQL users run `setupCacheTracking` once (idempotent) then serve via existing `KnexCacheServer`/`createCacheHttpHandlers`. Rollback: stop serving, drop companion tables/triggers via documented cleanup (setup remains non-destructive to business schema).

## Import boundaries

Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md). Knex/cache-server owns MySQL tracking and maintenance. Browser consumers use core/cache-http. Knex/cache remains only the documented legacy server alias during its compatibility window.

Verify packed ESM/CJS loading, declaration isolation, and browser module graphs. Browser client entries exclude remote LINQ implementations, query compilers, drivers, and server setup/assets. Driver-backed server entries may use their driver without depending on direct provider classes. Shared low-level transport code remains reusable. The shared separation change owns common boundary tooling and canonical Knex migration. This change owns its concrete entry implementation and checks.

## Durable submission integration

Use [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md) as the recovery contract. Extend the request receipts and replay validity introduced by add-durable-client-batches to MySQL/MariaDB within the existing transactional cache-server boundary. Verify duplicate dispatch and lost-acknowledgement recovery alongside ordinary batch behavior.

Freeze submitted operations before dispatch and preserve later edits separately. A deliberate revised operation gets a new ID after the earlier outcome is reconciled. Existing no-blind-retry rules continue to apply to unsupported or uncertain operations, while negotiated replay sends the unchanged journaled request. Expired receipts require explicit reconciliation.
