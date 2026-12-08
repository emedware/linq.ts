# Proposal

## Why

`fixtures/lq-sync/dist/bundle.js` (100204 B raw / 23546 B gzip) is the benchmark for
"sync lq-dsl sugar" size. Phase-1 analysis shows ~90% is dead code for its purpose:
a full async stack (`MemQueryable`, `MemStore`, transactions), the async
`WriteOnlyQueryable` (sync emits never use `SyncWriteOnlyQueryable`), the full
`DirectQueryable` operator set, merge/deleteFrom planners unused by `insert`, and
~23 KB of duplicated error strings. This change makes the sync bundle carry only
what sync sugar needs, with no behavior change.

## What Changes

- Add a sync-only core entry importing only sync runners/roots (no `AStore`,
  `ATable`, `MemQueryable`, `MemStore`, `MemTransaction`, `BoundTable`, async
  materializers); sync `from` stays API-identical.
- Add `constructLqEmitWriteSync` returning `SyncWriteOnlyQueryable` (sync
  dispatch, non-thenable); the plugin emits it for sync write templates so the
  async `WriteOnlyQueryable` drops out of sync bundles.
- Fix read emission to use the injected `__from` helper (`__from(__base)`) so
  sync bundles import only the sync `from`; fixes latent `ReferenceError` on
  plain-iterable read sources.
- Split `runDirectSync` so `insert` (and single-row paths) no longer pull
  `planMerge`/`planDeleteFrom`/async materializers; merge/deleteFrom stay
  available on the full entry.
- Dedupe/shorten sync-path diagnostics behind shared helpers; collapse the
  ~60 `unsupported()` stubs per write-only class to a trap (e.g. `Proxy` or
  shared thrower) preserving messages.
- Add bundle-size regression: `scripts/report-sizes.mjs` + fixture test assert
  raw/gzip under ratcheted ceilings.

## Capabilities

### New Capabilities

- `sync-bundle-diet`: Size contract for the compiled sync bundle: what a sync
  sugar bundle SHALL/SHALL NOT contain, and the ceilings it SHALL stay under.

### Modified Capabilities

- `sync-cud`: sync entry imports SHALL resolve to sync-only runners (no async
  stack in sync bundles).
- `write-only-queryable`: sync emit SHALL construct the sync write-only shape
  (non-thenable, sync dispatch) with unchanged result-mode semantics.
- `lq-build-plugin`: sync read emission SHALL route base detection through the
  injected sync `__from`; sync write emission SHALL target the sync emit
  helper. Invalid/unanalyzable templates still fail/fall back as today.

## Impact

`packages/core/src/{sync,mem,write-only,query}.ts` (additive new modules +
import narrowing; no public API change), `packages/lq/src/{emit,desugar,plugin}.ts`,
`fixtures/lq-sync/{src,scripts,test,refresh.sh,README}`. No grammar, parser, or
async-runtime behavior change. Risk: Rollup may still retain shared modules if
import graph is not cleanly split — mitigated by per-entry import audit in tasks.
