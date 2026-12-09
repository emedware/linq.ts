# sheets-fe-fixture Specification

## Purpose

Provides a FE-only fixture app that dogfoods the Google Sheets provider against a real spreadsheet while staying outside the pnpm workspace.

## Requirements

### Requirement: Workspace-excluded FE fixture on packed tarballs

The repo SHALL contain `fixtures/sheets-fe/`: a FE-only Vite + TypeScript app installing `@linq.ts/google-sheets` and `@linq.ts/core` from packed tarballs (or npm once published), with its own lockfile. The root `pnpm-workspace.yaml` SHALL NOT gain a `fixtures/*` entry, and root gates SHALL NOT resolve the fixture through the `workspace:` protocol.

#### Scenario: Clean-machine fixture install

- **WHEN** a developer follows the fixture README (pack library, `npm install` inside `fixtures/sheets-fe`)
- **THEN** the fixture builds and runs without touching root `node_modules` or `pnpm-workspace.yaml`.

### Requirement: Fixture login-to-query-to-write flow

The fixture SHALL let a user paste a spreadsheet ID, log in with Google, list discovered native tables, run a LINQ query, prepare table metadata, and perform insert/update/delete through `directCrud`, surfacing diagnostics (request counts) and provider errors (AUTH, INDETERMINATE, FORMULA_CELL) in the UI.

#### Scenario: First dogfood pass

- **WHEN** a user logs in and opens a disposable spreadsheet with a `Users` native table
- **THEN** the fixture shows its columns, returns the first 20 rows via `from('Users').take(20).toArray()`, and a `prepareTable` + insert round-trips a new row.
