# Tasks

## 1. Sync-only core entry

- [x] 1.1 Add sync-only module (`mem-sync.ts`) with `SyncMemStore/SyncMemTable/fromScalar/sync runDirect` importing nothing async; point `core/sync.ts` at it and verify core sync CUD suites pass.
- [x] 1.2 Split `runDirectSync` insert path so `insert` no longer imports `planMerge/planDeleteFrom`/merge materializers; verify sync insert/update/delete suites pass and async suites unchanged.
- [x] 1.3 Narrow `query.ts` imports on the sync path (or split utils) so the sync closure drops `stableKey/buildDictionary/buildLookup` unless used; verify no behavior change and record section bytes. (Measured: `stableKey`×36 genuinely used by sync runners/stages; `buildDictionary`/`buildLookup`×3 each retained only via `DirectQueryable` sync methods — legitimate, no split needed. Bundle 100204→75008 B raw / 23546→18280 B gzip after 1.1–1.2.)
## 2. Sync emit + plugin

- [x] 2.1 Add `constructLqEmitWriteSync` returning `SyncWriteOnlyQueryable` (sync dispatch, non-thenable, same result modes); verify sync write result-mode tests pass.
- [x] 2.2 Switch plugin sync write emission to the sync helper and sync read emission to `__from(__base)` with guarded sync import; verify fixture executes `2,4,6,8` and plain-iterable read sources no longer throw.
- [x] 2.3 Collapse `unsupported()` stubs to a shared trap with byte-identical messages; verify write-only rejection suites (sync + async) pass.

## 3. Size ratchet and docs

- [x] 3.1 Extend `scripts/report-sizes.mjs` with raw/gzip ceilings + `--check`, assert async markers absent and ceilings in `bundle.test.mjs`; verify `npm run bundle && npm run sizes && npm test` green with lower numbers recorded in `refresh.sh`/`README.md`. (74214 B raw / 18097 B gzip vs 100204 / 23546 baseline.)
- [x] 3.2 Dedupe sync-path diagnostics behind shared helpers without changing asserted diagnostics; verify lq + core suites green. (`throwWriteOnlyUnsupported` shared trap, `throwRowsAfterCount`/`throwWriteCountPredicate`+`gotLqValueLabel` shared helpers; all messages byte-identical.)
- [x] 3.3 Run `pnpm typecheck`, full lq + core suites, `npx biome check .`; update `apps/docs-site` sync/LQ bundle docs and `fixtures/lq-sync/README.md`; run `openspec validate slim-sync-bundle --strict` and reconcile every scenario. (typecheck clean, root 509 passing, biome clean, docs sizes+flavor updated, validate: valid, all 8 scenarios reconciled.)
