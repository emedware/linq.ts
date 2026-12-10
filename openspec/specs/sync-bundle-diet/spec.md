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

The fixture SHALL replace its monolithic `mem-cud` variants with base, narrow feature, and full `mem` controls. Each SHALL have recorded raw and gzip ceilings for plain and minified output. Narrow imports SHALL exclude unrelated feature implementations and reduce minified size relative to the full-memory equivalent. Historical baseline differences SHALL be recorded; historical raw or gzip targets SHALL NOT block completion. Current per-entry ceilings SHALL remain regression guards.

#### Scenario: Default bundle stays small
- **WHEN** packed fixtures are refreshed and their bundle, size, and test commands run
- **THEN** base and narrow feature outputs satisfy their recorded raw and gzip ceilings, and any exceeded ceiling fails verification

#### Scenario: Default bundle carries no CUD machinery; opt-in bundle does
- **WHEN** base, ordering-only, insert-only, and full-memory bundles are inspected and executed
- **THEN** the base excludes optional implementations, ordering-only adds no writes, insert-only excludes update/delete/merge planners, and full `mem` enables all memory features

### Requirement: Feature bundle negative controls
Packed-package fixtures SHALL prove missing-plugin diagnostics, explicit bare-import retention, and independent feature selection. Every narrow sync fixture SHALL remain parser-free, self-contained, and free of async memory execution code. Bundle assertions SHALL check absent implementations as well as successful results.

#### Scenario: Native verb without plugin
- **WHEN** the no-opt-in native insert fixture executes
- **THEN** it reports the exact `mem-insert` import and leaves its target unchanged

#### Scenario: Read and insert baseline comparisons
- **WHEN** the ordering and insert-only fixtures are rebuilt after modularization
- **THEN** the report compares them with the captured pre-change minified and gzip baselines, including the current ordered-read baseline of 16624 minified bytes and 5036 gzip bytes when unchanged at implementation start

#### Scenario: Sync full-memory control
- **WHEN** a sync application imports the full `mem` umbrella and bundles
- **THEN** all memory features work but async memory execution classes and the cross-provider join runner are absent
