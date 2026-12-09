# compiled-sync-fixture Specification

## Purpose

Workspace-excluded, tarball-installed fixture proving a compiled sync `lq` app ships parser-free: one `lq` command inserts even numbers from one `Set` into another via `@linq.ts/core/sync`, renders the result, and is bundled plain + minified with rollup for size benchmarking with content assertions.

## Requirements

### Requirement: Tarball-installed, workspace-excluded fixture

The fixture SHALL live under `fixtures/lq-sync/`, stay out of `pnpm-workspace.yaml`, be ignored by root `check:publish`/`check:imports`/`typecheck` gates like `sheets-fe`, install `@linq.ts/core` (and `lq` types) from packed tarballs via a `refresh.sh` (rebuild + `pnpm pack` + clean `npm install` + build), and apply the `lq-build-skill` to declare the fake sync global and write its one `lq` command.

#### Scenario: Clean-machine refresh
- **WHEN** running `sh fixtures/lq-sync/refresh.sh` from the repo root
- **THEN** tarballs are repacked, the fixture reinstalls from them (no `workspace:`), `npm run build` passes, and `git status` shows no workspace-glob change.

### Requirement: One sync insert Set-to-Set with visible result

The fixture app SHALL declare the fake sync `lq` global per the skill, run exactly one `lq` command inserting even numbers from a source `Set` into a target `Set` through `@linq.ts/core/sync`, and display the resulting numbers; the default data SHALL be deterministic (fixed seed set) so assertions are stable.

#### Scenario: Even-number insert
- **WHEN** the fixture runs with its default sets (e.g. source `{1..8}`, target `{}`)
- **THEN** the target/displayed result is exactly `[2,4,6,8]` with no async import or promise in the path.

### Requirement: Dual rollup bundles with size report and content assertions

The fixture SHALL bundle with rollup twice — plain and minified (e.g. `@rollup/plugin-terser`) — emit a size report (bytes + gzip for each), and its test SHALL assert both bundles contain the expected numbers (`2,4,6,8`) and contain no `lq` parser/desugar/`constructLqWrite`/`acorn` markers (parser-free via the new direct-verb emission).

#### Scenario: Benchmark and content check
- **WHEN** running the fixture's bundle + test steps after refresh
- **THEN** both bundles build, the size report lists plain/min bytes (+gzip), and tests pass: expected numbers present, parser markers absent.
