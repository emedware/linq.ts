# Sheets coordination — Apps Script deployment assets

Deployable endpoint for `@linq.ts/google-sheets/coordination-server`.

Explicit host actions (never automated by the library):

1. Create an Apps Script project bound to the spreadsheet (Extensions >
   Apps Script) or a standalone project with Sheets API access.
2. Paste/bundle the compiled server entry (`coordination-server`) plus
   synchronous seams (Apps Script services are synchronous; `doPost`
   dispatches via `SheetsCoordinator.handleSync`):
   - `CoordSyncSheetsTransport`: getSpreadsheetMetadataSync,
     readGridValuesSync, readByMetadataSync, findRowMetadataSync,
     createRowMetadataSync, deleteRowMetadataSync
   - `CoordSyncBatchTransport`: batchUpdateSync,
     readGridValuesBySheetIdSync
   - receipt sheet resolution via `receiptSheetIdResolverSync`
     (or pass `receiptSheetIdSync`/`spreadsheetAccessor`)
   Expose
   `doPost` from `createAppsScriptDoPost(...)`, and create the script
   lock via `LockService.getScriptLock()`.
3. Script Properties: `LINQ_COORD_SPREADSHEETS=<spreadsheet ids>` and
   optional `LINQ_COORD_TABLES=<table names>`.
4. Run `setupCoordination(...)` once (creates the receipt sheet
   `linq.ts-receipts` with its header schema; receipts are written to
   this sheet in the same native batch as business writes). Receipt reads
   are bounded to a scan window (default 10,000 rows); when the window
   fills, writes fail explicitly rather than overwriting receipts. Run
   `pruneExpiredReceiptRequests` through the batch transport under the
   script lock during maintenance to delete expired receipt rows (pruned
   ids are forgotten — prune only after client reconciliation windows).
5. Deploy as a web app with these settings (chosen in the Deploy dialog;
   they are NOT manifest fields):
   - **Execute as:** deploying user (`USER_DEPLOYING`, "Execute as me")
   - **Who has access:** `MYSELF` (or `DOMAIN` for Workspace apps) —
     authenticated principals only, never "anyone".

   One deployment = the single authority for its spreadsheet/store;
   every participating app must use the same deployment.

Optional quota admission (`add-sheets-request-scheduler`): pass
`admission: new AppsScriptSheetsAdmissionStore(<Script Properties host seam>, undefined, { lock: LockService.getScriptLock() })`
with `admissionCost` (default 8) and a stable non-secret
`admissionPrincipalKey` to `createAppsScriptCoordinator`. The store reloads
the persisted ledger before every mutation and fails closed on persist
errors; the supplied lock serializes the short reserve across invocations
(without it, sequential invocations still cannot double-spend, but truly
simultaneous ones can race). The coordinator then takes the business
critical section separately and charges every actual Google call —
discovery, preflight reads, receipt lookup, commit batch, status writes —
against the per-operation budget; exhaustion mid-preflight exits the lock
and returns a structured `quota-deferred` response (definite, pre-plan
discarded). The ledger is bounded (expired entries/scopes prune on every
reload). It covers this one deployment; external quota consumers remain
invisible.

Boundaries: human edits and direct API writers outside the endpoint can
race coordinated writes; the advisory status range (`coordStatusCells`)
is diagnostics only and never grants lock ownership. See
`coordination-server` exports and the docs site coordination page.

## Cache adapter (`@linq.ts/google-sheets/cache-server`)

The same deployment host can serve `SheetsCacheServer` behind
`createSheetsCacheRpcHandler(...)`: run `setupSheetsCache(...)` once
(provisions the `linq.ts-cache-*` companion sheets and captures the
initial snapshot), expose only the fixed `describe|pull|push|maintain`
RPC operations, and schedule `maintain()` from host code. The cache
server uses the same script-lock authority as the coordinator; see
`cache-server` exports and the docs site cache page.
