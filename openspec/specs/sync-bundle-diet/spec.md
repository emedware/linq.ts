# sync-bundle-diet Specification

## Purpose

Keeps the compiled sync lq-dsl bundle minimal so sync sugar stays cheap to ship, while behavior stays identical.

## Requirements

### Requirement: Sync bundle size ceilings

The compiled sync fixture bundle SHALL stay under ratcheted raw and gzip ceilings checked by its size report and tests.

#### Scenario: Bundle stays small

- **WHEN** `npm run bundle && npm run sizes && npm test` runs in `fixtures/lq-sync`
- **THEN** `dist/bundle.js` and `dist/bundle.min.js` report raw and gzip bytes under the ceilings recorded in `scripts/report-sizes.mjs`, and the test fails if any ceiling is exceeded.

#### Scenario: Sync bundle carries no async stack

- **WHEN** inspecting `dist/bundle.js`
- **THEN** it contains no `MemQueryable`, `MemStore`, `MemTable`, `MemTransaction`, `BoundTable`, `runTransaction`, `materializeMergeSource` (async), `runArrayMerge`/`runSetMerge` (async), `runArrayDeleteFrom`/`runSetDeleteFrom` (async), or async `WriteOnlyQueryable` markers (`joinPending`, `pending promise`, `then` delegation to count).

### Requirement: Sync bundle keeps behavior

The slimmed bundle SHALL execute the fixture's insert (`2,4,6,8`) and stay parser-free and self-contained.

#### Scenario: Fixture still passes

- **WHEN** the slimmed bundles run
- **THEN** all existing `bundle.test.mjs` assertions hold: expected numbers present, parser markers absent (`desugar`, `acorn`, `parseLqBody`, `constructLqWrite`), no external `@linq.ts/*` imports, and execution prints `2,4,6,8`.

### Requirement: Default bundle at read-only size with mem-cud variant ceilings

The default fixture bundle SHALL stay under lowered raw and gzip ceilings recorded in
`scripts/report-sizes.mjs`; the `+mem-cud` variant (fixture with the opt-in import) keeps the
pre-split ceilings.

#### Scenario: Default bundle stays small

- **WHEN** `npm run bundle && npm run sizes && npm test` runs in `fixtures/lq-sync`
- **THEN** the default bundle reports raw and gzip bytes under the lowered ceilings, and the
  test fails if any ceiling is exceeded.

#### Scenario: Default bundle carries no CUD machinery; opt-in bundle does

- **WHEN** inspecting both outputs
- **THEN** the default bundle contains none of the CUD markers while the `+mem-cud` output
  contains `runDirectSync`, `planMerge`, `SyncWriteOnlyQueryable`, and
  `constructLqEmitWriteSync` (markers-present assertion guards the `sideEffects: false` +
  bare-import retention).
