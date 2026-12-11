<p align="center">
  <img src="https://raw.githubusercontent.com/eddow/linq.ts/master/apps/docs-site/assets/favicon.svg" width="96" height="96" alt="linq.ts logo" />
</p>

# @linq.ts/google-sheets

[![npm version](https://img.shields.io/npm/v/@linq.ts/google-sheets.svg)](https://www.npmjs.com/package/@linq.ts/google-sheets)
[![npm downloads](https://img.shields.io/npm/dm/@linq.ts/google-sheets.svg)](https://www.npmjs.com/package/@linq.ts/google-sheets)
[![Support on Ko-fi](https://img.shields.io/badge/Support-Ko--fi-ff5e5b?style=for-the-badge&logo=kofi&logoColor=white)](https://ko-fi.com/emedware)

> 📚 [Documentation](https://linq-ts.emedware.dev/)

Native-table Google Sheets provider: one spreadsheet as the database, native tables as query roots, several tables per sheet.

```ts
import { GoogleSheetsStore, FakeSheetsTransport } from '@linq.ts/google-sheets'

// Applications own auth and inject an authenticated transport.
// Tests use the fake; production wraps the Google client (see below).
const transport = new FakeSheetsTransport('spreadsheet-id', [
  { tableId: 'tbl_users', tableName: 'Users', columns: [{ name: 'id', type: 'NUMBER' }, { name: 'name', type: 'TEXT' }], rows: [[1, 'Ada']] },
])
const provider = new GoogleSheetsStore({ spreadsheetId: 'spreadsheet-id', keys: [{ tableName: 'Users', keys: ['id'] }] }, transport)

// Deferred reads reuse the memory pipeline (partial predicates, joins, aggregates)
const rows = await provider.from<User>('Users').where({ active: true }).orderBy((u) => u.age).toArray()

// Writable roots carry the table handle; compose directCrud for insert/update/delete
import { directCrud } from '@linq.ts/core/direct'
const db = directCrud(provider)
await provider.prepareTable('Users')
await db.table<User>('Users').insert([{ id: 3, name: 'Cy' }])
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

## Broader boundaries

- ID generation and cross-provider date/time policy are external (see provider-core work outside this change).
- Metadata addressing is not compare-and-swap, isolation, or rollback: transaction/batch/versioned guarantees reject before mutation.
- Concurrent column reordering between schema read and write remains a documented limitation; application coordination is required.
