# Tasks

## 1. Generic CUD contracts (no duplication)

- [ ] 1.1 Parameterize `AExecutor/WriteTarget/ATable/AStore/WriteExecutor` over `Async extends boolean` with `Await<Async, ...>` returns and `Async=true` defaults; verify `tsc --noEmit` green with async call sites untouched.
- [ ] 1.2 Add sync write-only source (`SyncQuerySource` surface, sync count/rows state machine sharing the existing mode logic, non-thenable); verify rows-then-count reuse, count-then-rows rejection, retained failure, unsupported-member throws.
- [ ] 1.3 Add sync `materializeMergeSource` edge (sync `toArray`/iterable spread, async-source rejection before mutation); verify merge/deleteFrom parity with async on arrays and Sets.

## 2. sync.ts R/W surface

- [ ] 2.1 Add writable `from()` overload returning a sync table for `MemHandle`, read-only otherwise; sync verbs delegate through the `Async=false` store.
- [ ] 2.2 Sync `writeOptions()` overload sharing `normalizeWriteOptions`; verify read-source and post-execution rejection.

## 3. Verification and docs

- [ ] 3.1 Sync parity tests: insert/update/delete/upsert/mergeFrom/deleteFrom, `expected:'one'`, `allowFullTable`, clone detachment, Set backing.
- [ ] 3.2 Run `pnpm typecheck`, core test suite, `npx biome check .`; update docs-site core CUD pages and `packages/core/README.md`.
- [ ] 3.3 Run `openspec validate add-sync-cud --strict` and reconcile every scenario.
