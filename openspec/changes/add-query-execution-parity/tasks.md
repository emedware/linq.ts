# Tasks

## 1. Shared integration matrix

- [ ] 1.1 Add deterministic users/departments seeds, fixed expected results and isolated memory/SQLite lifecycle helpers; verify fresh state per scenario and database cleanup after failures.
- [ ] 1.2 Add fluent/runtime/compiled adapters with the real build-plugin bundling path; verify every required cell runs and intended lq templates are transformed rather than silently executed at runtime.
- [ ] 1.3 Add filter/project, ordered paging and explicit-bind scenarios in all six read cells, including quoted SQL-like text; verify fixed rows and SQL binding assertions.
- [ ] 1.4 Add select-into join and group-into aggregate-filter scenarios in all six read cells; verify independent expected results, no construction/inspection I/O and one statement per supported SQL terminal.
- [ ] 1.5 Expose pnpm test:parity with scenario/provider/mode failure labels and document required coverage plus dialect exclusions; verify a deliberately failing cell exits nonzero with its identity.

## 2. Writes and transaction contracts

- [ ] 2.1 Add fresh-seed insert/update/delete scenarios across memory/SQLite and all three execution modes; verify affected counts and final rows independently.
- [ ] 2.2 Add transaction-bound read-your-writes, commit and sentinel rollback checks for memory and SQLite through the existing callback API; verify original errors and exact post-settlement rows.
- [ ] 2.3 Add process-isolated compiled memory feature-injection and missing-plugin/no-mutation controls; verify prior test imports cannot satisfy plugin prerequisites accidentally.
- [ ] 2.4 Document write/transaction coverage and mode boundaries alongside the tests and relevant apps/docs-site examples; verify examples use existing supported APIs.

## 3. Runnable SQLite consumer

- [ ] 3.1 Add workspace-excluded fixtures/sqlite-cli with fresh packed core/lq/Knex install and cleanup-safe report/write entry point; verify it runs without service credentials or workspace aliases and Knex remains private.
- [ ] 3.2 Add deterministic report/binding, commit and rollback output assertions plus README commands; verify clean refresh and example execution succeed and unexpected outcomes exit nonzero.
- [ ] 3.3 Register parity and example refresh as required verify:release stages when add-packed-consumer-release-checks is available, and update release documentation; verify both commands run and failures propagate.

## 4. Final integration verification

- [ ] 4.1 Run pnpm test:parity, the SQLite consumer refresh, pnpm test, pnpm typecheck and pnpm check; verify existing continuation, SQL and write regressions remain covered.
- [ ] 4.2 Run npx biome check . and the integrated release command when available; verify no formatting or integration failures remain.
- [ ] 4.3 Review and update apps/docs-site for all delivered examples and commands; verify documented output, binding guidance and private-package status match implementation.

