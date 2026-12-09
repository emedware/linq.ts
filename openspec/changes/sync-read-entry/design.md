# Design: sync-read-entry

## Context

`fixtures/lq-sync/dist/bundle.js` is 40.9% CUD machinery (~29KB of 71.6KB): planners, appliers,
handler dicts, `runDirectSync`, `SyncWriteOnlyQueryable`, emit-write helpers. The `slim-sync-bundle`
change proved import-edge discipline works; this change inverts the polarity — reads are the
default, CUD is one additive side-effect import — so no consumer file changes except the one
fixture line that actually writes.

## Approach

1. **New `mem-cud.ts`** owns the write machinery outright: `planDeleteFrom`, `planMerge`,
   `applyArrayMerge/DeleteFrom`, `applySetMerge/DeleteFrom`, `arrayDirectHandlers`,
   `setDirectHandlers`, `runArrayDirectSync`, `runSetDirectSync`, `runDirect`, `runDirectSync`,
   `assertSingle`, `resolvePatch`, `materializeMergeSourceSync`, `assertScalarInsertable`,
   plus the `SyncMemStore.doExecute` patch, the `SyncMemTable`/verb wiring, and the
   `SyncWriteOnlyQueryable` install. All CUD machinery lives in exactly one module
   (verified today: `mem-sync.ts` is the only file referencing these symbols).
2. **`mem-sync.ts` keeps shared leaf helpers** (`cloneRow`, `matchesPartial`, `toArrayPredicate`,
   `definedPatch`, `isObjectCollection`, `scalarCollectionKind`, `isAsyncQueryable`) + readable
   `from` (object collections yield live-collection `DirectQueryable` views, never tables).
   Barrels (`index`/`mem`/`provide` `export * from './mem-sync'`) stay clean automatically —
   machinery is in `mem-cud.ts`, which no barrel re-exports.
3. **`sync.ts` public names unchanged minus `fromScalar`** (deleted): `from`, `isTable`, marker
   guards, `SyncQueryable` types. `SyncMemTable`/`SyncMemStore`/`syncStore`/`writeOptionsSync`/
   `SyncWriteOnlyQueryable` move behind the `mem-cud` edge. `package.json` gains the
   `./mem-cud` subpath.
4. **Write verbs cut too**: `ATableBase`'s 12 verb one-liners + `executeCommand*` are write-edge
   (reachable only via `SyncMemTable`, which only `mem-cud` constructs). `AQueryTable`'s
   forwarding loop is shared read surface — untouched.
5. **`fromScalar` deleted** (not deprecated): 3-overload wrapper, zero logic beyond
   `SyncMemStore.instance.from`; `from` owns the scalar branch. Fixture `main.ts` switches to
   `from` (verified: same `scalarCollectionKind` path).
6. **lq plugin auto-injects the opt-in**: write-template emission splices
   `import '@linq.ts/core/mem-cud'` alongside the existing `__from`/`__lqEmit` splices
   (`plugin.ts` precedent). Sugar users never write it; hand-written CUD adds the one line.
7. **Fixture**: `main.ts` gains `import '@linq.ts/core/mem-cud'`; default bundle drops to
   read-only numbers (ceilings lowered, old numbers kept as the `+mem-cud` variant ceilings);
   README records both. Existing `bundle.test.mjs` assertions hold on the `+mem-cud` output.

## Alternatives considered

- **Separate `sync-read` edge (previous revision)**: every consumer edits imports; two entries
  to maintain. Rejected — additive polarity needs exactly one new file + one fixture line.
- **Per-verb tree-shaking**: verbs are one-liners; machinery is the weight. Subsumed — verbs
  move with the edge, no per-verb work.
- **Cold-op extraction first** (`direct-setops` etc.): 7% vs 14%, N edges vs one.
  Deferred — after this change.

## Risks

- `sideEffects: false` + side-effect import: Rollup must retain the bare
  `import '@linq.ts/core/mem-cud'`. Bare imports are always retained (only *unused named*
  exports drop), and the package's existing `installUnsupportedStubs` precedent relies on the
  same. Mitigation: fixture test asserts markers present in the `+mem-cud` bundle.
- Missing opt-in is a runtime `TypeError`, not a type error (`SyncQueryable` types stay whole).
  Accepted: same contract as the `direct-join` pattern; loud, never silent.

