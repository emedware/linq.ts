# Tasks

## 1. Core bases

- [x] 1.1 Add AStore (execute/executeReturning, abstract beginTransaction, concrete transaction(targets, callback) over it, single generic execution path) and ATable (native verbs) to packages/core/src and verify mem unit tests for the new bases pass
- [x] 1.2 Migrate mem store/table (mem.ts) onto AStore/ATable with mem singleton and verify packages/core mem-crud/direct-crud tests pass unmodified in behavior
- [x] 1.3 Migrate LQ lowering off getWriteBinding onto the ATable path and verify packages/lq CUD tests pass with identical error messages

## 2. Providers

- [x] 2.1 Migrate KnexCrudProvider onto AStore/ATable (implement beginTransaction + dialect doExecute, inherit transaction()) with native table() roots and verify packages/knex cud + transaction tests pass
- [x] 2.2 Migrate IndexedDB provider onto AStore/ATable (implement beginTransaction + dialect doExecute, inherit transaction()) with native store() roots and verify packages/idb write + transaction tests pass
- [x] 2.3 Migrate Google Sheets provider onto AStore/ATable (implement beginTransaction + dialect doExecute, inherit transaction()) with native table() roots and verify its provider tests pass

## 3. Entrypoints and cleanup

- [x] 3.1 Ship ./ mem + from sugar and ./sync sync-only from, remove ./direct export, and verify package exports + publish-fence check pass
- [x] 3.2 Delete direct-crud.ts, WRITE_TARGET_BINDING/getWriteBinding/requireWriteBinding, overProto/cached1 when orphaned, Direct* types, stale aliases, and verify grep finds no remaining references
- [x] 3.3 Apply provider/store/table terminology and remove read-only root types across code publics and verify tsc + biome pass

## 4. Docs and verification

- [x] 4.1 Update apps/docs-site CUD/provider pages for native verbs, store transaction(), mem/from entrypoints, and terminology, and verify documented snippets run as written
- [x] 4.2 Run full test suite and Biome check and verify zero failures before archive
