# @linq.ts/google-sheets (private)

Native-table Google Sheets provider: one spreadsheet as the database, native tables as query roots, several tables per sheet.

```ts
import { GoogleSheetsProvider, FakeSheetsTransport } from '@linq.ts/google-sheets'

// Applications own auth and inject an authenticated transport.
// Tests use the fake; production wraps the Google client (see below).
const transport = new FakeSheetsTransport('spreadsheet-id', [
  { tableId: 'tbl_users', tableName: 'Users', columns: [{ name: 'id', type: 'NUMBER' }, { name: 'name', type: 'TEXT' }], rows: [[1, 'Ada']] },
])
const provider = new GoogleSheetsProvider({ spreadsheetId: 'spreadsheet-id', keys: [{ tableName: 'Users', keys: ['id'] }] }, transport)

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
- Text, number/currency/percent, boolean, dropdown, and unspecified mixed scalars decode from unformatted effective values. Blanks (including omitted trailing cells) decode as `null`; incompatible values and cell errors raise contextual decoding errors naming spreadsheet/table/column/cell.
- Unsupported chip columns require an explicit codec before retrieval. Date/time columns preserve native serial values unless a shared/caller `dateCodec` is supplied — the provider introduces no global date policy.

## Authentication injection

The provider never sees credentials. Inject an authenticated `SheetsTransport`:

- Enable the Sheets API, share the spreadsheet with a service account or use user OAuth.
- Implement the narrow `SheetsTransport` surface (metadata discovery, grid reads, filtered reads/writes, `AppendCellsRequest.tableId` appends, developer-metadata lifecycle) over your authenticated `googleapis` client or fetch.
- Reads retry with bounded exponential backoff; uncertain appends never auto-retry (indeterminate outcomes report explicitly).

## Broader boundaries

- ID generation and cross-provider date/time policy are external (see provider-core work outside this change).
- Metadata addressing is not compare-and-swap, isolation, or rollback: transaction/batch/versioned guarantees reject before mutation.
- Concurrent column reordering between schema read and write remains a documented limitation; application coordination is required.
