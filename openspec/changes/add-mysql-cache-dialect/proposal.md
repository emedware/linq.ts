# Proposal

## Why

`setupCacheTracking` currently supports only SQLite and PostgreSQL (`CacheDialect = 'sqlite' | 'pg'`), so MySQL/MariaDB applications cannot use browser-cached-store synchronization despite Knex itself supporting MySQL. The companion-metadata/clock/trigger design maps to MySQL with dialect-specific DDL, locking, and type rules.

## What Changes

- Add `'mysql'` to `CacheDialect` (`mysql`/`mysql2`/`mariadb` clients), covering `inspectCacheSchema` (columns, PK, `AUTO_INCREMENT` generated keys, FK discovery via `information_schema`), companion DDL (backtick quoting, InnoDB/`BIGINT` seq, `ON DUPLICATE KEY UPDATE`), MySQL triggers, and clock locking (`SELECT ... FOR UPDATE` on the clock row inside an InnoDB transaction).
- Extend `KnexCacheServer` lock/pull/push paths for MySQL: row-lock the clock row, `GET_LOCK` only if design requires (prefer row lock), handle MySQL result shapes (`rows` vs fields), `INSERT ... ON DUPLICATE KEY` upserts, and unsigned/bigint key handling per `fieldSerialization`.
- Keep SQLite/PostgreSQL behavior byte-identical; unsupported dialects still reject explicitly with updated supported list.
- Add MySQL tests: unconditional fake/inspection unit coverage plus live MySQL/MariaDB tests gated on `MYSQL_CONNECTION_STRING` (pending otherwise, mirroring PG cache tests); update the existing test that asserts `mysql` is unsupported.
- Update `@linq.ts/knex/cache-server` README and docs-site Knex/cache guidance (engine prerequisites: InnoDB, trigger privileges, binary logging not required).

Out of scope: other dialects (MSSQL/Oracle/etc.), non-InnoDB engines (MyISAM has no transactions/locking), MariaDB-specific divergence beyond `mariadb` client alias if discovered during implementation (record as capability notes).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `knex-cache-tracking`: setup/server/maintenance SHALL support MySQL/MariaDB (InnoDB) in addition to SQLite and PostgreSQL, with identical synchronization semantics and explicit prerequisites/rejection otherwise.

## Impact

`packages/knex/src/cache-setup.ts` and `cache-server.ts` (dialect branches, DDL/trigger generation, lock/read paths), `packages/knex/tests/cache.test.ts` (unsupported-dialect assertion changes) plus new MySQL test file, `packages/knex/package.json` devDependency for `mysql2` test driver if needed, README and docs-site cache pages. No changes to `store-cache-sync` contract, browser client, or SQLite/PG paths.

## Entry-point conformance

This change SHALL conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md), proposed by add-provider-entrypoint-separation. Knex/cache-server owns MySQL tracking and maintenance. Browser consumers use core/cache-http. Knex/cache remains only the documented legacy server alias during its compatibility window.

## Durable execution dependency

Depends on add-durable-client-batches and conforms to [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md). Extend the request receipts and replay validity introduced by add-durable-client-batches to MySQL/MariaDB within the existing transactional cache-server boundary. Verify duplicate dispatch and lost-acknowledgement recovery alongside ordinary batch behavior.
