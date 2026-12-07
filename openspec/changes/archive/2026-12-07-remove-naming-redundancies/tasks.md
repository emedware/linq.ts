# Tasks

## 1. Core executor singularity

- [x] 1.1 Delete `interface Executor` from `packages/core/src/cud.ts`, drop `implements` on `AExecutor`, retype all `Executor<…>` slots to `AExecutor<…>` (`WriteTarget.owner`, `ATable.owner`/`executor()`, `BoundTable`, `MemStore`/`MemTransaction`, transaction interfaces), convert `CUD` to `type CUD<H> = AExecutor<H>`, and verify `npx tsc --noEmit -p packages/core/tsconfig.json` passes
- [x] 1.2 Collapse the capability ladder: move `beginScopedTransaction` onto `AStore`, delete `TransactionalCUD`, `ScopedTransactionalCUD`, `hasScopedTransactions`, re-base `Transaction`/`ScopedTransaction` on `AExecutor`, and verify core typecheck passes
- [x] 1.3 Delete `CudSource` alias and update its import sites, and verify core typecheck passes
- [x] 1.4 Check `WriteExecutor` references outside `write-only.ts`; inline/delete if internal, otherwise keep, and verify core typecheck passes
- [x] 1.5 Delete `RoMemSource`/`RwMemSource` (verify zero non-doc references and no barrel export first) and verify core typecheck passes

## 2. Provider + test rename batch

- [x] 2.1 Rebuild core (`npx tsdown -p packages/core`), delete `MemCrudSource`/`MemCrudProvider`, `KnexCrudSource`/`KnexCrudProvider`/`KnexQueryProvider`, `IndexedDbCrudTarget`/`IndexedDbProvider`/`IndexedDbQueryProvider`, update provider `src`, and verify knex/idb/sheets/lq typechecks pass
- [x] 2.2 Update all in-repo tests to canonical names (`MemStore`/`MemTable`, `KnexStore`/`KnexTable`, `IndexedDbStore`/`IndexedDbTable`) and verify all five package suites pass (core 487, knex 122, idb 27, lq 116, sheets 37)
- [x] 2.3 Remove `CUD`/`Executor` from `packages/core/src/index.ts` type exports (keep `AExecutor` + deprecated `CUD` alias), prune stale re-exports, and verify typecheck + publish fence pass

## 3. Docs + spec prose hygiene

- [x] 3.1 Update `packages/*/README.md` executor/table terminology (`ACud`→`AExecutor`, `Crud`→`Store`/`Table`, capability ladder names) and verify READMEs describe the shipped API
- [x] 3.2 Update `apps/docs-site` snippets referencing deleted names (`MemCrudProvider`, etc.) and verify docs-site typecheck/build passes
- [x] 3.3 Refresh stale type names in `openspec/specs/cud-array`, `cud-knex`, `provider-*` prose (no requirement changes) and verify `openspec validate remove-naming-redundancies` passes

## 4. Integration verification

- [x] 4.1 Run full gates: `npx tsc --noEmit` per package, `npx biome check` on all touched files, all five mocha suites, `pnpm check:imports`, `pnpm check:publish`, verifying zero errors
