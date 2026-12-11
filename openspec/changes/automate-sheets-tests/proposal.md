# Proposal

## Why

The Sheets provider has deterministic fake-transport tests and a tarball-installed browser fixture, but its live contract suite is a placeholder and browser dogfooding requires manual interaction. Automated real-API and browser checks will expose Google API mismatches and fixture regressions before a Sheets release.

## What Changes

- Replace the live placeholder with an explicit, unattended Sheets integration command using the existing authenticated fetch transport and test-only Google authentication.
- Provision typed native tables in isolated per-run worksheets inside a dedicated shared test spreadsheet; verify reads, writes, metadata identities, formulas, and neighboring-table preservation against independent API observations.
- Authenticate CI through Workload Identity Federation and service-account impersonation; support local Application Default Credentials without introducing credentials into the provider.
- Add credential-free Chromium coverage of the packed Sheets fixture using mocked GIS and controlled Sheets HTTP responses.
- Add separate live/browser commands and CI jobs, bounded cleanup and failure reporting, and setup documentation. Keep general release verification credential-free and retain a manual check for actual Google login/consent.

## Capabilities

### New Capabilities

- `sheets-test-automation`: repeatable real-API contract execution, disposable resource lifecycle, unattended authentication, explicit opt-in behavior, and CI integration.

### Modified Capabilities

- `sheets-fe-fixture`: automated browser verification of the existing packed login/query/write flow, with external GIS and Sheets endpoints controlled by the test harness.

## Impact

- `packages/google-sheets/tests/live.contract.test.ts`, existing fake and transport tests, and test-only authentication/setup helpers.
- `fixtures/sheets-fe` scripts/browser checks and the shared Chromium harness; fixtures remain excluded from the workspace and installed from tarballs.
- Root/package test commands, dedicated GitHub Actions workflows, and test-only Google auth dependencies. The repository currently has no `.github` workflows.
- Fixture/provider developer guidance and relevant docs-site setup/testing instructions.
- External setup: a Google Cloud project with Sheets API enabled, a test service account, an editor-shared disposable spreadsheet, and CI federation configuration. No external resources are created by this planning change.

No provider API changes, automatic publishing, credential-dependent general release gates, automated Google account login, or changes to Sheets publication status are included.
