# Sheets FE fixture (workspace-excluded dogfood app)

FE-only Vite + TypeScript app that exercises the real Google Sheets provider:
login with Google (GIS token client) -> list native tables -> run
`from(table).take(20)` -> `prepareTable` + insert/update/delete via `directCrud`.
It installs `@linq.ts/google-sheets` and `@linq.ts/core` from packed tarballs,
like an external user — never through the `workspace:` protocol.

Root `pnpm-workspace.yaml` intentionally has no `fixtures/*` entry, and root
gates (`check:publish`, `check:imports`, `typecheck`) ignore this directory.
Its own `npm install` creates a fixture-local `node_modules` + lockfile.

## Prerequisites

- A Google Cloud **OAuth client ID** (Web application):
  - Authorized JavaScript origin: `http://localhost:5274` (fixed fixture port)
  - Scope requested at runtime: `https://www.googleapis.com/auth/spreadsheets` only
- A **disposable spreadsheet** (the fixture writes and clears cells):
  - Create a fresh sheet, add headers `id | name` plus a data row, then
    `Format > Convert to table` and name it `Users`.
  - Copy the `spreadsheetId` from the spreadsheet URL.
  - Never point the fixture at a spreadsheet you care about.

## Setup (clean-machine install)

```sh
# From the repo root: rebuild libs, repack tarballs, wipe node_modules,
# reinstall the fixture from the tarballs, verify the build.
pnpm pack:fixture                       # or: sh fixtures/sheets-fe/refresh.sh
sh fixtures/sheets-fe/refresh.sh --dev  # same + starts npm run dev
```

Inside `fixtures/sheets-fe` the same via npm: `npm run refresh` / `npm run refresh:dev`.

First time only (env lives in git-ignored `.env`, values stay on your machine):

```sh
cd fixtures/sheets-fe
cp .env.example .env   # then fill VITE_GOOGLE_CLIENT_ID (+ optional VITE_SPREADSHEET_ID)
```

```sh
cd fixtures/sheets-fe
npm install            # creates package-lock.json + node_modules locally
npm run build          # must pass with no workspace: protocol
npm run dev            # serves http://localhost:5274
```

`package.json` pins `file:./vendor/*.tgz`; verify with
`npm ls @linq.ts/google-sheets @linq.ts/core` (no `workspace:`) and
`git status` on root `pnpm-workspace.yaml` stays clean.

## Manual dogfood checklist

1. Open `http://localhost:5274` (or `?spreadsheetId=<id>`), paste the disposable
   `spreadsheetId`, click **Login with Google**.
2. **List tables** shows `Users` with columns `id:NUMBER, name:TEXT`.
3. **Run from(table).take(20)** returns the first 20 rows.
4. **prepareTable** reports `prepared`/`skipped`; then **insert**
   `{"id":3,"name":"Cy"}` round-trips a new row.
5. **update**/**delete** with match `{"id":3}` affect one row.
6. Errors surface in the log: expired token -> `AUTH/no-retry`
   (re-click Login); uncertain append -> `INDETERMINATE` (recover with
   `prepareTable`, never re-append); formula overwrite -> `FORMULA_CELL`.
7. The log shows request counts; tokens live in memory only (Logout clears).

## Troubleshooting

- OAuth `redirect_uri_mismatch` / origin error: the Client ID must authorize
  exactly `http://localhost:5274` (fixed `vite.config.ts` port, `strictPort`).
- GIS blocked: allow `https://accounts.google.com/gsi/client` in blockers.
- Stale pack: `npm run build` failing on new APIs means re-pack from the root.

## Automated checks (credential-free) vs live API vs manual login

- **Automated browser check (no Google access):** `pnpm test:sheets:browser`
  from the repo root refreshes packed tarballs and drives the production
  build in headless Chromium with synthetic GIS + controlled Sheets HTTP
  responses. Requires a Chromium binary (`CHROME_PATH` or Playwright
  Chromium); fails nonzero with install guidance when missing. Coverage is
  mocked at the external boundary - provider, transport, and UI code are the
  shipped artifacts.
- **Live API contract (explicit, credential-dependent):** `pnpm
  test:sheets:live` from the repo root (see
  `packages/google-sheets/README.md` "Live contract tests" for setup). Not
  part of ordinary tests or release verification.
- **Manual real-login checklist above stays the authority** for actual Google
  OAuth consent and live Sheets behavior. Automated coverage never performs
  real Google login.

### Automated browser check details

- Command: `npm run test:browser` in this directory, or `pnpm
  test:sheets:browser` from the repo root (refreshes packed tarballs first).
- Serves `dist/` on the fixed port `5274` (`strictPort`; refuses a stale port)
  and drives headless Chromium with pre-navigation injection
  (`scripts/mock-preinject.js`: synthetic GIS token client + stateful Sheets
  v4 responses at the external `sheets.googleapis.com` boundary).
- Unexpected external requests fail the run; request summaries are redacted.
- Prerequisites: a Chromium binary (`CHROME_PATH` or Playwright Chromium).
  No Google credentials, no network, finite deadlines.
