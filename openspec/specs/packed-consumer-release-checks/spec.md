# packed-consumer-release-checks Specification

## Purpose

Proves that release artifacts work for external consumers and gives maintainers one reproducible release verification entry point.

## Requirements

### Requirement: Isolated artifact consumption

The consumer check SHALL install freshly packed core and lq artifacts outside workspace resolution, without workspace links or source aliases. It SHALL fail on unresolved local package dependencies and preserve the publication allow-list.

#### Scenario: Clean consumer installation
- **WHEN** a maintainer runs the documented consumer refresh command
- **THEN** the libraries are rebuilt and packed, a clean fixture install succeeds, and all installed @linq.ts dependencies resolve to those artifacts rather than workspace sources.

### Requirement: Advertised entry point compatibility

The consumer check SHALL verify every advertised core and lq export under its declared runtime conditions, and verify declarations using TypeScript NodeNext and Bundler resolution. Optional build dependencies SHALL be required only for consumers exercising the build plugin.

#### Scenario: Runtime and type resolution
- **WHEN** the installed-artifact compatibility checks run
- **THEN** advertised ESM and CommonJS entry points load successfully and representative typed consumers compile in both resolution modes without source path mappings.

#### Scenario: Runtime-only installation
- **WHEN** a consumer installs the runtime without optional plugin peers
- **THEN** runtime lq queries execute without requiring build tooling.

### Requirement: Executable documented examples

The check SHALL execute the documented public-package quickstarts, runtime lq and compiled lq examples against installed artifacts and assert deterministic results. Documentation and executable examples SHALL share snippets or have a drift check.

#### Scenario: Quickstart verification
- **WHEN** a documented filter and projection example or compiled lq example changes
- **THEN** the consumer check executes the corresponding example and fails for incorrect output, stale snippets, or missing packaged assets.

### Requirement: Complete local release verification

A documented release command SHALL run build, typecheck, tests, non-mutating Biome checks, existing import/publication/grammar gates, fresh consumer checks, lq-sync bundle assertions and Sheets fixture build checks. It SHALL run the parity and browser checks when those changes are integrated, require no credentials, and exit nonzero for any failed required stage.

#### Scenario: Failed required stage
- **WHEN** a required fixture assertion or compatibility check fails
- **THEN** release verification exits nonzero and identifies the failing stage.

#### Scenario: No live credentials
- **WHEN** release verification runs without Google or database service credentials
- **THEN** all local stages run and the output explicitly distinguishes live Sheets checks as separate manual checks rather than claiming they passed.
