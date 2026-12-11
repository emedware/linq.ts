# Design

## Context

See proposal.md for motivation. packages/lq/tests/lq-compile-knex.test.ts already compares emitted calls with runtime lq, using compileSource and injected emit helpers. Knex test support creates SQLite tables and records SQL. Existing memory/Knex operator parity tests remain valuable. This change adds a cohesive integration matrix rather than replacing those tests. Existing continuation, explicit-bind, CUD and transaction specs remain authoritative.

## Goals / Non-Goals

**Goals:** Exercise actual plugin transformation, independent expected results, fresh mutation state and a runnable SQLite workflow.
**Non-Goals:** New query syntax, another SQLite provider, expanding SQL dialect guarantees, IndexedDB transaction parity or publishing Knex.

## Decisions

- Put shared deterministic scenarios and expected outcomes alongside lq integration tests; provide a dedicated test:parity script selecting those tests. Include a small users/departments dataset with ties, empty matches, and a quoted SQL-like string. Use explicit expected rows/counts; pairwise agreement alone is insufficient.
- Define six required read and write cells: memory/SQLite crossed with fluent/runtime/compiled. Cover filter/project, deterministic order+page, explicit binding, select-into join and group-into aggregate filtering. Use currently supported syntax and equivalent fluent operations; no automatic capability skip. Keep dialect-dependent null/collation behavior outside the shared matrix and document it.
- Compile fixture TypeScript modules through the real lq build plugin with a local bundler, then execute emitted modules against supplied provider roots. Assert intended templates were transformed so fallback cannot pass as compiled coverage. Existing compileSource unit tests remain unchanged unless useful helpers can be extracted without coupling fixtures to test internals.
- Run insert/update/delete on a fresh dataset per mode and compare counts plus final rows. Reset SQL query logs after setup. Register required memory feature plugins explicitly; isolate processes for checks proving plugin auto-injection or missing-plugin/no-mutation behavior, because global side effects can mask regressions.
- Exercise transaction commit, read-your-writes and sentinel rollback via the existing store transaction callback, on memory and SQLite. Use these as provider contract checks, not a fictional transaction DSL; within callbacks use transaction-bound roots. Always destroy SQLite handles and clean temporary compiled modules in finally blocks.
- Add a small runnable SQLite report/write example under fixtures/sqlite-cli, isolated from the workspace and installed from packed core/lq/Knex artifacts. Keep Knex private. Assert bound SQL and report values, show commit and deliberately caught rollback, and close the database. Test:parity covers the matrix; the example refresh runs independently.
- If verify:release exists, register test:parity and the example refresh as required stages; otherwise retain standalone commands and document the integration dependency. Recommended order is packed consumer checks, then this change, then browser dogfood.

## Risks / Trade-offs

- [Shared bug across modes] → Independently authored expectations plus SQL statement/binding assertions.
- [Global plugin registration masks missing features] → Dedicated process boundaries for isolation checks.
- [SQL ordering differences] → Explicit total ordering for ordered assertions; compare unordered multisets without dropping duplicates elsewhere.
- [Semantic discrepancies discovered] → Pin existing contracts and report contradictions; do not broaden supported language scope in a test change.

## Migration Plan

Add scenarios incrementally, preserving existing regressions and provider tests. Expose dedicated commands and integrate release verification. Rollback removes added tests/example and their command registrations; no schema migration.

