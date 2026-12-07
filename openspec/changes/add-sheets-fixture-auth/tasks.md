# Tasks

## 1. Browser auth entrypoint

- [x] 1.1 Add `src/auth-browser.ts` with GIS lazy-load, `requestGoogleAccessToken({ clientId, scopes })` (in-memory token, `prompt: ''` refresh path), and `createFetchSheetsTransport(getToken)` covering all `SheetsTransport` methods with Bearer fetch, AUTH/QUOTA/NETWORK mapping, and safe-read backoff only. Verify unit tests with stubbed `fetch`+GIS cover 401 mapping, quota retry, and no token leakage into error messages.
- [x] 1.2 Add `./auth-browser` subpath export (ESM/CJS/types) via tsdown multi-entry, keeping core `index.ts` dependency-free of it. Verify `pnpm --filter @linq.ts/google-sheets build` emits `dist/auth-browser.*` and core bundle imports no `window`/`gis`.
- [x] 1.3 Document the subpath, scopes (`spreadsheets` only), and token-in-memory contract in package README and verify the documented import path typechecks in a scratch file.

## 2. Workspace-excluded FE fixture

- [x] 2.1 Scaffold `fixtures/sheets-fe/` (own `package.json` private, `vite.config.ts` fixed port, `index.html`, `src/main.ts`, `.env.example`, `.gitignore`, `README.md` with pack+install steps) installing `@linq.ts/google-sheets`/`@linq.ts/core` from packed tarballs. Verify clean `npm install` + `npm run build` inside the fixture with no `workspace:` protocol and no root `pnpm-workspace.yaml` change.
- [x] 2.2 Implement fixture flow: spreadsheetId input (URL param + localStorage), Login button, discovered table/column list, `from(table).take(20).toArray()` runner, `prepareTable` + `directCrud` insert/update/delete panel, diagnostics and AUTH/INDETERMINATE/FORMULA_CELL error surface. Verify against a disposable spreadsheet per README (manual dogfood checklist in fixture README).
- [x] 2.3 Confirm root gates ignore the fixture: `pnpm check:publish`, `check:imports`, `pnpm typecheck`, and `npx biome check .` pass with fixture files git-tracked; verify `git ls-files 'packages/*/package.json' 'apps/*/package.json'` still excludes `fixtures/`.

## 3. Docs-site linkage

- [x] 3.1 Link the fixture and its scopes/setup from the sheets setup/provider pages with Client ID origin and disposable-spreadsheet warnings. Verify with regenerated highlights.

## 4. Integration verification

- [x] 4.1 Run `pnpm typecheck`, `pnpm --filter @linq.ts/google-sheets test`, package build, and import/publish checks. Verify core entry stays credential-free and browser subpath loads only in browser.
- [x] 4.2 Run docs-site highlight/check/build and verify the fixture links and auth-browser snippet render.
- [x] 4.3 Run `openspec validate add-sheets-fixture-auth --strict` and reconcile every scenario before marking implementation complete.
