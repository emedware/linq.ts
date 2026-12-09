# Proposal

## Why

Read-only lq-sync sugar (`from`/`orderby`/`select` over in-memory sets) bundles ~9–10KB raw of
in-memory CUD machinery it never executes (`planMerge`/`planDeleteFrom`, both appliers, both
handler dicts, `runDirectSync`, `materializeMergeSourceSync`, `SyncWriteOnlyQueryable`, emit-write
helpers — 40.9% of `bundle.js`). Set sugar is mostly read-only; the write edge should be opt-in —
additively, so no existing file changes.

## What Changes

- New side-effect module `@linq.ts/core/mem-cud`: owns the write machinery
  (`plan*`/`apply*`/handler dicts/`run*Direct*`/`materializeMergeSourceSync`/`assertSingle`/
  `resolvePatch`/`SyncMemStore.doExecute` wiring/`SyncWriteOnlyQueryable` install). Importing it
  once (any file in the app) patches CUD onto the sync roots. Not importing it = reads only.
- Default `sync` edge becomes read-only with zero consumer changes: `from` returns readable
  `DirectQueryable` views (live collection, no write verbs); `SyncMemTable`/`SyncMemStore`/
  `syncStore`/`writeOptionsSync`/emit-write helpers move behind the `mem-cud` import.
- **Loud, not silent:** write verbs without the import throw `TypeError: not a function`
  (same contract as the `direct-join` prototype-patch pattern). The existing insert fixture
  gains one line: `import '@linq.ts/core/mem-cud'`.
- `fromScalar`: discarded outright (one-line `SyncMemStore.instance.from` alias; `from` already
  owns the scalar branch via `scalarCollectionKind`). Fixture switches to `from`.
- Read-only becomes the measured baseline: second ceiling set in `scripts/report-sizes.mjs`
  for the (now default) bundle; the old full-sync numbers recorded as the `+mem-cud` delta.

## Capabilities

### New Capabilities

- `sync-read-entry`: read-by-default sync entry with additive CUD opt-in; write verbs and
  machinery load only behind `import '@linq.ts/core/mem-cud'`.

### Modified Capabilities

- `sync-bundle-diet`: default-bundle ceilings drop to the read-only numbers; no-CUD-machinery
  marker scenario applies to the default bundle; `+mem-cud` variant keeps the old ceilings.

## Impact

- `packages/core/src/{mem-sync.ts,mem-cud.ts,sync.ts}` (split + edge move; `sync.ts` public
  names unchanged minus `fromScalar`), `packages/core/package.json` (`./mem-cud` subpath),
  `packages/lq/src/{desugar.ts,plugin.ts}` (write templates auto-inject the `mem-cud` import
  edge — sugar users never write it by hand), `fixtures/lq-sync` (one import line + ceilings +
  README).
- Async/providers untouched. `index.ts`/`mem.ts`/`provide.ts` barrels: `export * from
  './mem-sync'` must not re-pin the machinery — the split puts machinery in `mem-cud.ts`
  which no barrel re-exports.
