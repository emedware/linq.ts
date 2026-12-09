# sync-bundle-diet Specification (delta)

## Purpose

Default bundle at read-only size; `+mem-cud` variant keeps the pre-split ceilings.

## ADDED Requirements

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
