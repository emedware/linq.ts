# Design

## Context

See proposal.md. `packages/google-sheets` core entry (`index.ts`) is `sideEffects: false` and credential-free; `adapters.ts:wrapGoogleClient` currently throws. The provider consumes only the `SheetsTransport` interface; auth lives in the injected implementation. `pnpm-workspace.yaml` covers `packages/*` + `apps/*` only, and `check-publish-fence.mjs` enumerates `packages/*/package.json` + `apps/*/package.json` via `git ls-files`.

## Goals / Non-Goals

Goals: an additive browser subpath needing zero core changes; a runnable FE-only fixture consuming the packed library like an external user. Non-goals: login UI inside the package, token persistence, service-account flows in the fixture, adding `fixtures/*` to the workspace.

## Decisions

### Independent `auth-browser` entrypoint (not core)

New `src/auth-browser.ts` + package `exports['./auth-browser']` (ESM/CJS/types via tsdown multi-entry). It exports `requestGoogleAccessToken({ clientId, scopes })` (lazy-loads GIS `https://accounts.google.com/gsi/client`, token-client, in-memory token, `prompt: ''` re-request on 401) and `createFetchSheetsTransport(getToken)` implementing all 8 `SheetsTransport` methods over `fetch` + `Bearer`, mapping 401/403 -> `AUTH/no-retry`, 429 -> `QUOTA/safe-retry`, 5xx/network -> `NETWORK`, with `withReadBackoff` on safe reads only and indeterminate propagation on uncertain append. Core `index.ts` untouched; browser file never imported by core/provider/source. Alternative (putting GIS in core deps): rejected — breaks Node/SSR, forces GIS download on every consumer, violates static-import gate spirit.

### Fixture outside workspace, tarball-installed

`fixtures/sheets-fe/` with own `package.json` (`private: true`, `packageManager: pnpm@10.7.1` pinned but standalone), `vite.config.ts`, `index.html`, `src/main.ts`, `.env.example` (`VITE_GOOGLE_CLIENT_ID`, `VITE_SPREADSHEET_ID`), `.gitignore` (own `node_modules`, `dist`, `.env`), `README.md` (pack `pnpm --filter @linq.ts/google-sheets pack`, `pnpm --filter @linq.ts/core pack`, `npm install <tarballs>`, `npm run dev`). Root `pnpm-workspace.yaml` unchanged; fence script unchanged UNLESS it globs the fixture — verify it still enumerates only `packages/*`+`apps/*` after fixture files are git-tracked. Fixture UI: spreadsheetId input (URL param + localStorage), Login button, table list, query runner, prepare/insert/update/delete panel, diagnostics + error surface. Alternative (add `fixtures/*` to workspace): rejected per user constraint; kills the "installs like an outsider" dogfood value.

## Risks / Trade-offs

- GIS script load failure / popup blocked -> surface actionable error, fixture aborts login without touching provider.
- ClientID origin mismatch (localhost vs port) -> README documents exact authorized origin, fixture binds fixed port.
- Tarball drift (fixture tests stale pack) -> README mandates re-pack before dogfood; CI-less fixture never gates root tests.
- Token in memory only: refresh requires re-click; acceptable for fixture, documented.

## Migration Plan

Additive only. No migration: core consumers unaffected; fixture is new untracked-then-tracked dir; docs-site links fixture without changing provider behavior pages.
