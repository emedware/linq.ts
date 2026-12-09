# Tasks: sync-read-entry

- [x] 1.1 New `packages/core/src/mem-cud.ts` owning the write machinery (`plan*`, `apply*`,
  handler dicts, `run*Direct*`, `runDirect*`, `assertSingle`, `resolvePatch`,
  `materializeMergeSourceSync`, `assertScalarInsertable`, `SyncMemStore.doExecute` patch,
  `SyncMemTable`/verb wiring, `SyncWriteOnlyQueryable` install); slim `mem-sync.ts` to shared
  leaf helpers + readable `from`. `tsc` clean, core suite green.
- [x] 1.2 `sync.ts`: drop `fromScalar`, move tables/store/CUD names behind the edge; add
  `./mem-cud` export in `packages/core/package.json`. Delete `fromScalar` from all barrels;
  fixture `main.ts`: `fromScalar` → `from` + `import '@linq.ts/core/mem-cud'`.
- [x] 2.1 lq plugin: write-template emission auto-splices `import '@linq.ts/core/mem-cud'`
  (tests: write template output contains the splice; read template output does not).
- [x] 3.1 Fixture: lower default ceilings to read-only numbers (default `src/main.ts`:
  read-only `from`/`orderby`/`select`; `+mem-cud` write variant in `src/main-cud.ts`), keep
  old numbers as `+mem-cud` variant ceilings in `report-sizes.mjs`; no-CUD-markers assertion
  on the default bundle + markers-present assertion on `+mem-cud`; record both in
  `fixtures/lq-sync/README.md`.
- [x] 4.1 Final verification: `npx tsc --noEmit`, full suites (core 168 / lq 129 / idb 27 /
  knex 122 / sheets 37), `npm run bundle && npm run sizes && npm test` in `fixtures/lq-sync`
  (both variants 5/5 + new), `npx biome check .`, `openspec validate sync-read-entry --strict`.
- [x] 4.2 Update `apps/docs-site` sync/LQ bundle docs for the new entry + flavor; update
  `notes/optim.md` §3 (strike the CUD-split item with measured numbers).
