# Proposal

## Why

The Google Sheets provider has no dogfood path: `src/adapters.ts` is a throwing placeholder, so a developer cannot log in with Google and query a real spreadsheet without hand-rolling a `SheetsTransport`. A FE-only fixture app would exercise real auth, discovery, queries, and writes against live Sheets.

## What Changes

- Add an independent browser entrypoint in `packages/google-sheets` exposing a GIS token-client login helper plus a `fetch`-based `SheetsTransport` factory, without touching the credential-free core provider entry.
- Add `fixtures/sheets-fe/`: a FE-only Vite app that logs in with Google, instantiates `GoogleSheetsProvider` from the published-tarball install, and dogfoods discovery, queries, `prepareTable`, and direct CUD.
- Keep the fixture outside the pnpm workspace: no `pnpm-workspace.yaml` change, no workspace protocol. The fixture installs `@linq.ts/google-sheets` from a packed tarball plus `@linq.ts/core` from npm/pack, with its own lockfile.
- Document fixture setup (Client ID origins, scopes, disposable spreadsheet) in `apps/docs-site` sheets pages.

## Capabilities

### New Capabilities

- `sheets-browser-auth`: Browser-only Google login + fetch transport producing a ready `SheetsTransport` for `GoogleSheetsProvider`.
- `sheets-fe-fixture`: FE-only dogfood app exercising login, discovery, queries, and writes against a real spreadsheet.

### Modified Capabilities

## Impact

`packages/google-sheets` gains one additive subpath entry (`./auth-browser` ESM/CJS/types) with no core import changes; core `index.ts` stays credential-free and `sideEffects: false`. `fixtures/sheets-fe/` is git-tracked but workspace-excluded with its own `package.json`, `vite.config`, `.env.example`, and README. `pnpm check:publish` / static-import gates are extended only if they enumerate entry globs. Docs-site sheets setup page links the fixture and scopes.
