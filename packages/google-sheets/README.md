<p align="center">
  <img src="https://linq-ts.emedware.dev/favicon.svg" width="96" height="96" alt="linq.ts logo" />
</p>

# @linq.ts/google-sheets

[![npm version](https://img.shields.io/npm/v/@linq.ts/google-sheets.svg)](https://www.npmjs.com/package/@linq.ts/google-sheets)
[![npm downloads](https://img.shields.io/npm/dm/@linq.ts/google-sheets.svg)](https://www.npmjs.com/package/@linq.ts/google-sheets)
[![Support on Ko-fi](https://img.shields.io/badge/Support-Ko--fi-ff5e5b?style=for-the-badge&logo=kofi&logoColor=white)](https://ko-fi.com/emedware)

> 📚 [Documentation](https://linq-ts.emedware.dev/)

Native-table Google Sheets provider: one spreadsheet as the database, native tables as query roots, several tables per sheet.

```ts
import { GoogleSheetsStore } from '@linq.ts/google-sheets'
import { createFetchSheetsTransport, requestGoogleAccessToken } from '@linq.ts/google-sheets/auth-browser'

type User = { id: number; name: string; active: boolean; age: number }

// Browser: use your OAuth client ID and an existing spreadsheet with a Users table.
const token = await requestGoogleAccessToken({ clientId: 'YOUR_GOOGLE_CLIENT_ID' })
const transport = createFetchSheetsTransport(() => token)
const provider = new GoogleSheetsStore({
  spreadsheetId: 'YOUR_SPREADSHEET_ID',
  keys: [{ tableName: 'Users', keys: ['id'] }],
}, transport)

// Deferred reads reuse the memory pipeline (partial predicates, joins, aggregates).
const rows = await provider.from<User>('Users').where({ active: true }).orderBy((u) => u.age).toArray()

// Prepare row metadata before writes; supply values for the table's existing columns.
await provider.prepareTable('Users')
await provider.execute(provider.table<User>('Users'), {
  kind: 'insert',
  rows: [{ id: 3, name: 'Cy', active: true, age: 30 }],
})
```

## Native discovery and typing

- `from(tableName)` is synchronous and performs zero requests; terminals fetch fresh metadata + grid values.
- Names, stable table IDs, column names/types, ranges, and footer presence come from native metadata. Missing/duplicate/empty schemas fail explicitly.
- **Type your columns in the Sheets UI.** Each native column has a type menu (Text, Number, …). Columns left untyped report as `UNSPECIFIED`: reads still decode (numeric strings coerce to numbers), but inserts into `NUMBER`-expecting flows may 500 on the API side, and key comparison is safest when the declared type matches the stored values. If `spreadsheets.get` omits `columnProperties`, the browser transport recovers names from the header row (types stay `UNSPECIFIED`) — set types explicitly to avoid this.
- Text, number/currency/percent, boolean, dropdown, and unspecified mixed scalars decode from unformatted effective values. Blanks (including omitted trailing cells) decode as `null`; incompatible values and cell errors raise contextual decoding errors naming spreadsheet/table/column/cell.
- Discovery gaps (table created but metadata not yet visible to the API) surface as `INVALID_SCHEMA`/`TABLE_NOT_FOUND` with the spreadsheet/table in context — wait for propagation or re-convert via `Format > Convert to table`.
- Unsupported chip columns require an explicit codec before retrieval. Date/time columns preserve native serial values unless a shared/caller `dateCodec` is supplied — the provider introduces no global date policy.

## Authentication injection

The provider never sees credentials. Inject an authenticated `SheetsTransport`:

- Enable the Sheets API, share the spreadsheet with a service account or use user OAuth.
- Implement the narrow `SheetsTransport` surface (metadata discovery, grid reads, filtered reads/writes, `AppendCellsRequest.tableId` appends, developer-metadata lifecycle) over your authenticated `googleapis` client or fetch.
- Reads retry with bounded exponential backoff; uncertain appends never auto-retry (indeterminate outcomes report explicitly).

### Browser login (`./auth-browser`)

Browser apps import the independent subpath — the core entry stays
credential-free and loads no GIS script:

```ts
import { createFetchSheetsTransport, requestGoogleAccessToken } from '@linq.ts/google-sheets/auth-browser'
import { GoogleSheetsStore } from '@linq.ts/google-sheets'

const token = await requestGoogleAccessToken({
	clientId: import.meta.env.VITE_GOOGLE_CLIENT_ID,
	// scopes defaults to ['https://www.googleapis.com/auth/spreadsheets'] only
})
const transport = createFetchSheetsTransport(() => token)
const provider = new GoogleSheetsStore({ spreadsheetId, keys: [{ tableName: 'Users', keys: ['id'] }] }, transport)
```

- Scope is spreadsheets-only (`https://www.googleapis.com/auth/spreadsheets`); request no broader scope.
- Tokens live in memory only (module cache + `clearGoogleAccessToken()` for logout); the library never writes them to `localStorage`/cookies.
- GIS (`https://accounts.google.com/gsi/client`) lazy-loads on first login; expired tokens surface `AUTH`/`no-retry` (re-click Login for a `prompt: ''` refresh).

## Request scheduling (optional, `./scheduling`)

Quota-aware dispatch with one retry owner per actual request. A scheduler
instance promises capacity only for its participating requests: other apps
sharing the same project/principal consume the same Google quota outside
it (reactive 429 handling stays on).

```ts
import { createSheetsRequestScheduler } from '@linq.ts/google-sheets/scheduling'
import { createFetchSheetsTransport } from '@linq.ts/google-sheets/auth-browser'

const scheduler = createSheetsRequestScheduler({
	quotaKeys: { project: 'my-project', principal: 'service-account' }, // stable, never token-derived
})
const transport = createFetchSheetsTransport(getToken, { scheduler })
```

Defaults (policy headroom, not measured Google quota): 55/min per principal
and 275/min per project per request class, per-spreadsheet concurrency 1,
queue 1000, 8 attempts, 1s→32s capped exponential backoff with jitter,
120s overall deadline. Valid `Retry-After` hints (delta-seconds or HTTP
date) are lower bounds and may exceed the cap; beyond the deadline the call
terminates without dispatch. Tokens are acquired at dispatch. Writes retry
only when definitely uncommitted, or when receipt-protected durable replay
preserves the exact frozen request (same ID/payload/cursor); lost append
responses are never blindly repeated. Compatible same-turn reads may share
one native batch request (`readGridValuesBatch`); independent pushes never
merge. Observe waits via `onStatus` (`queued`/`retrying`/`dispatched`/
`settled`, no secrets). Custom transports are opaque: wrap explicitly with
`scheduleSheetsCall` or disable their internal retry owner.

Server admission: coordinate/cache endpoints reserve a conservative budget
before the business lock (`admission` + `AppsScriptSheetsAdmissionStore`
from `coordination-server`/`cache-server`). Synchronous Apps Script handlers
return `{ outcome: 'quota-deferred', retryAfterMs, quotaScope }` instead of
sleeping under the lock; browser clients given the same scheduler keep the
original promise pending and re-send the identical frozen request.

## Broader boundaries

- ID generation and cross-provider date/time policy are external (see provider-core work outside this change).
- Metadata addressing is not compare-and-swap, isolation, or rollback: transaction/batch/versioned guarantees reject before mutation.
- Concurrent column reordering between schema read and write remains a documented limitation; application coordination is required.

## Live contract tests (explicit, credential-dependent)

Ordinary tests never touch Google: the live suite reports a visible skip
unless explicitly opted in, and ambient credential variables alone never
enable it. The explicit live command validates configuration before any
mutation and fails nonzero with actionable guidance.

**External setup (operator-owned, once):**

1. Google Cloud project with the Sheets API enabled.
2. A test service account; share the disposable test spreadsheet with it as
   **editor**.
3. Local runs: externally configured Application Default Credentials -
   `gcloud auth application-default login` with a principal that can
   impersonate the test service account, or `GOOGLE_APPLICATION_CREDENTIALS`
   pointing at an impersonation-capable config. CI: Workload Identity
   Federation + service-account impersonation (see `.github/workflows/sheets-live.yml`).
4. No JSON key blob, login popup, or long-lived CI service-account key.

**Variables and commands:**

- `LINQ_SHEETS_LIVE=1` - explicit opt-in (required; credentials alone never enable live).
- `GOOGLE_SHEETS_TEST_SPREADSHEET_ID` - disposable spreadsheet ID (required).

```sh
node scripts/sheets/check-live-preflight.mjs  # local preflight, touches nothing
pnpm test:sheets:live       # explicit live run (preflight + scenarios + teardown)
pnpm test:sheets:cleanup    # expired-leftover cleanup (24h+, recognized names only)
```

Live runs create uniquely named worksheets + typed native tables inside the
designated spreadsheet, verify against independent raw API observations, and
attempt teardown on success and failure. Exit 0 lists every scenario as
`passed (live)`; failures name the stage and resource IDs with bearer/key
material redacted. `google-auth-library` is a dev-only dependency of the
test path - it never enters runtime dependencies or browser bundles.

## Write coordination (optional, multiple application writers)

When several apps/users/tabs write one spreadsheet, route writes through a
deployed Apps Script endpoint — the single server authority — instead of
the direct transport. Reads stay direct; writes and `prepareTable` run
server-side under one script lock (bounded wait, released on every path).

```ts
import { SheetsCoordinationClient } from '@linq.ts/google-sheets/coordination'
import { CoordinatedGoogleSheetsStore } from '@linq.ts/google-sheets/coordinated-provider'

const coordinator = new SheetsCoordinationClient({
	spreadsheetId: 'YOUR_SPREADSHEET_ID',
	transport, // authenticated POST transport to your deployed endpoint
})
const provider = new CoordinatedGoogleSheetsStore(
	{ spreadsheetId: 'YOUR_SPREADSHEET_ID', keys: [{ tableName: 'Users', keys: ['id'] }], coordinator },
	transport, // direct SheetsTransport for reads
)
await provider.prepareTable('Users')
await provider.table('Users').insert([{ id: 3, name: 'Cy' }])
```

- `./coordination` — browser-capable client/contracts only (no provider,
  no server code). `./coordination-server` — deployable endpoint
  (`createAppsScriptCoordinator`, `createAppsScriptDoPost`,
  `setupCoordination`); deployment is an explicit host action — web app: execute as deploying user (`USER_DEPLOYING`), access `MYSELF`/`DOMAIN` only (see
  `apps-script/README.md`).
- Outcomes are contextual: **busy** (lock timeout, no mutation, retryable),
  definite failures (nothing applied), and **indeterminate** (mutation may
  have applied — query `coordinator.queryReceipt(requestId)`; never blindly
  re-append). Accepted writes and their durable receipt commit in ONE
  native `batchUpdate`, so same-`requestId` replay is safe; expired
  receipts or requestId reuse with a different payload require explicit
  reconciliation.
- An optional status range is advisory diagnostics only — tampered/stale
  status cells never grant lock ownership.
- **Human-edit boundary:** coordination excludes only participating
  endpoint writers. Human edits, formula recalculation, and direct API
  writers outside the endpoint can still race; no isolation is promised
  against them.

## Cache sync (optional, offline browser tables)

Sheets-backed apps can keep offline local LINQ tables (IndexedDB) over
the coordinated spreadsheet. The server is snapshot-based: durable
observed state lives in reserved companion sheets, every pull/push
reconciles a full scan under the coordinator lock, whole-batch
conflicts refuse everything, and accepted writes + receipts commit in
one native `batchUpdate`.

```ts
import { createSheetsCacheTransport } from '@linq.ts/google-sheets/cache'
import { BrowserCachedStore, cachedDbConfig } from '@linq.ts/idb/cache'

const transport = createSheetsCacheTransport({ transport }) // authenticated endpoint seam
const cache = new BrowserCachedStore(cachedDbConfig('fam'), descriptor, {
	pov: 'alice',
	transport,
	// Required: the endpoint advertises participating-apps consistency.
	allowParticipatingAppConsistency: true,
})
await cache.pull()
await cache.from('Parents').insert([{ id: 0, name: 'offline' }]) // negative temp id
await cache.push() // positive key allocated server-side; FK refs remapped atomically
```

- `./cache` — browser transport client only (shared cache-sync
  contracts; no provider/server graph). `./cache-server` — companion
  setup (`setupSheetsCache`), `SheetsCacheServer`, fixed-operation RPC
  handler (`createSheetsCacheRpcHandler`), and callable maintenance.
- **Consistency scope:** the endpoint advertises
  `consistencyScope: 'participating-apps'` — exclusion covers
  coordinator writers only. Human edits are discovered on the next
  scan (current value/deletion), never excluded; the browser opt-in
  above acknowledges that boundary before pushes are enabled.
- Human-inserted keys are accounted for by rescanning before
  allocation; formula columns are observation-only; oversized batches
  reject before mutation. Schedule `maintainSheetsCache(...)` from
  host code to reclaim expired snapshots/tombstones/receipts. Tombstone
  age comes from the server's `retainTombstonesMs` option (the RPC
  maintenance payload is ignored); age-reclaimed boundaries raise the
  retained floor so older cursors reset-required instead of missing a
  deletion.
- Whole-batch `batchRequestId` replay: the terminal receipt commits in
  the same native batch as accepted mutations, so a batched push's
  first accepted response is the recorded planned result (byte-identical
  to its replay); later post-commit refinements (e.g. formula outcomes)
  arrive on the next pull from the returned cursor.
