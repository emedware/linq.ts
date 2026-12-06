# Design

## Context

See proposal.md and provider-google-sheets/spec.md. Core defines QueryProvider, QuerySource, WriteTarget, CUD, and optional scoped transactions. IndexedDB demonstrates a package-level provider with local evaluation, while mem-linq supplies reusable synchronous/asynchronous query operators. Direct CRUD composes on writable roots. Partial predicates, EFL provenance, and versioned execution are separate active changes to coordinate at shared contracts.

Google native tables expose IDs, names, column names/types, ranges, and footer properties. Developer metadata supports addressing row/column locations through data filters. There is no native SQL-style key predicate in those writes. A DataFilter selects either metadata, A1, or a grid range, so metadata alone does not provide an atomic row-key/column-name intersection.

## Goals / Non-Goals

Implement native-table reads and identity-addressed table-local writes with explicit platform capability boundaries. Reuse shared query semantics. Table setup happens in the Sheets UI, with an explicit provider metadata preparation step for writable records. ID generation and a shared date/time policy remain external. Apps Script deployment, a lock service, formula synthesis, and global schema-header conventions are outside this change.

## Decisions

### Package and transport

Add packages/google-sheets as @linq.ts/google-sheets, following the existing ESM/CJS/declaration build pattern. GoogleSheetsProvider accepts an authenticated transport/client plus spreadsheetId and per-table key configuration. Depend on shared core contracts only. Define a narrow injectable Sheets transport for metadata discovery, grid reads, value filters, table append, and developer metadata requests. Applications own OAuth/service-account setup and token refresh. A documented adapter can wrap the Google client or authenticated fetch without requiring credentials in provider configuration.

Validate responses and map quota/auth/network errors with operation context, excluding credentials. Use bounded exponential backoff for safe read requests and definitely rejected quota requests. Do not retry an uncertain append automatically. Diagnostics expose request counts and locally evaluated operations, useful for quota-aware applications and tests.

### Discovery and schema

Resolve public table names against spreadsheets.get metadata and retain stable tableId and sheetId. Refresh relevant table/schema state at terminal execution or before writing. A provider discovery cache may retain IDs, but never treat prior row coordinates as record identity. from() is synchronous and creates deferred roots without network requests. Expose writable table roots through a table() factory consistent with existing SQL providers and direct composition support, while from() retains ordinary QuerySource behavior.

Read columnName/columnType from native metadata, exclude headers and optional footers, and skip wholly blank records. Duplicate/empty names fail explicitly. Columns with unsupported chip types require an explicit codec before retrieval. Text, number/currency/percent, boolean, dropdown, and unspecified mixed scalars decode using unformatted effective values. Native percentages retain their stored numeric value. Blanks decode as null, including omitted trailing cells. Errors report spreadsheet/table, column, and cell address. DATE/TIME/DATE_TIME retain native serial values unless shared/caller codecs are supplied, with no silent locale-dependent conversion. Expose native type metadata so a later shared date policy can integrate.

### Query execution

Represent a deferred operation pipeline and delegate local operators to DirectQuerySource/MemQuerySource after a terminal fetches decoded rows. Reuse existing helper/default behavior and the partial predicate change. Keep snapshot caching local to one execution so repeat terminal calls refresh by default. Deduplicate table reads within an execution where possible, and use batchGet for independent ranges. Joins and grouping materialize the required table inputs. Async iteration traverses a fetched snapshot and closes local iteration on break, without claiming server cursor streaming. Never imply different API reads share an isolated snapshot.

Carry engine-neutral provenance if the EFL contract is present and retain ordinary projection shapes otherwise. Local aggregates may run after fetching a table. Column pruning is allowed only when it preserves query semantics and key/formula metadata needs. Include the same readable/mapped field constraints as other provider integrations.

### Keys, preparation, and metadata lifecycle

Per-table key declarations refer to native column names and may be composite. Applications supply key values, including for manual records. Validate uniqueness/missing keys before preparing or mutating. Explicit prepareTable(tableName) scans existing records and registers compact, document-visible, table-scoped row metadata. It is repeatable and preserves foreign metadata. Metadata IDs remain opaque location handles distinct from application key values.

Preparation requires a stable table while locations are being attached. This is a setup/maintenance operation, and its tutorial must say so. New manually entered rows remain readable and require preparation before metadata-addressed edits. Reconcile stale metadata and changed keys during explicit preparation without silently reassigning another record's identity. Check metadata quotas before exhausting them and give a contextual resource-limit error.

For record updates, resolve matching complete key identities, obtain exactly one corresponding metadata ID, and re-read the metadata-addressed row to verify the current key. Missing/ambiguous associations reject. Send metadataId in the write filter, never the previously observed row number. If another preceding sheet row is removed, Google's associated row location remains the write target. If the target metadata is removed, report a missing/indeterminate target rather than selecting its old coordinates.

Whole-row metadata addresses the sheet row, so table-scoped identities may coexist on that row for side-by-side tables. Build sparse value arrays using skip entries for unrelated columns and unchanged fields. Use explicit empty strings to clear cells, since null write entries mean skip. Validate these semantics in the real API contract suite. Never clear a complete metadata-selected sheet row when neighboring tables exist.

### CUD and deletion semantics

Support insert, update, and delete with supplied identities and existing match/cardinality/full-table safety rules where reliable. Prepare all patches and reject formula targets before issuing a write. Function patches run on detached decoded snapshots using existing conventions. Treat patches as field changes, preserving formatting and all untouched/formula cells. Count results derive from affected record identities and successful per-record responses, not API updatedCells. Returning variants supply detached row images and reject when a requested image cannot be reliably produced.

Append through AppendCellsRequest.tableId. Preserve caller-supplied keys, omitting formula values. Attach record metadata through the preparation workflow after appending, reconciling by logical key. An append may succeed while metadata attachment fails. Report that state explicitly so recovery prepares the existing record without re-appending it. Do not pretend append plus metadata preparation is one atomic action. Duplicate-key prechecks cannot guarantee database uniqueness against external simultaneous insertion, and the documentation must state this limitation.

Define delete as clearing the record's cells within its native table using sparse metadata-addressed updates, including its formula cells as an explicit record deletion. Do not delete the sheet row or shift neighboring table data. Blank records are omitted by reads. Keep tombstoned metadata until explicit preparation cleans it, and reject future writes when the visible key is absent. New inserts append rather than reusing a tombstoned record's metadata ID. This is a proposed storage-level default chosen to preserve neighboring tables.

Reject upsert and mergeFrom initially with explicit unsupported-capability errors because current remote read/write primitives cannot guarantee their atomic semantics. A multi-row command may have partial remote progress across independent requests, so return structured progress/errors and avoid promising rollback. Do not advertise beginTransaction, scoped callback transactions, atomic batches, or versioned conditional-write support without a native implementation proving the required guarantees. EFL reads may use the provider, but atomic save capability is unavailable in this initial adapter.

### Human edits, formulas, and concurrency boundary

Resolve current column names/positions before execution, and address prepared records by metadata rather than cached row numbers. Native metadata follows associated locations during supported structural edits. Validate whole-row insertion/deletion, table-only sorting, and record moves against a disposable real spreadsheet, because moving values within part of a row is different from moving the row dimension. Unsupported metadata/key movements fail validation and require preparation instead of positional fallback.

Sparse row values still depend on current column positions, and a metadata filter cannot express a dynamic row/column intersection. Concurrent column reordering between schema read and write therefore remains a documented limitation. The provider supports schema/layout edits between operations, with fresh discovery, while structural edits during writes require application coordination. This change adds no lock infrastructure or promise of compare-and-swap. Plain concurrent field edits follow Sheets' write behavior.

Retrieve formula expressions and effective values together when deciding whether a target cell is writable. Reject ordinary patch assignments to formula cells detected during preparation, preserve untouched formulas, and rely on Sheets alone to populate formulas on append. Do not introduce autofill/copyDown or a special formula-generated-column schema. A formula added concurrently after inspection is another check/write race, covered by the same documented limitation.

### Tutorial and documentation

Create docs-site /google-sheets/provider and /google-sheets/setup, plus snippets, navigation/search, and package README. Walk through creating a spreadsheet, entering headers/data, Format > Convert to table, naming Users, setting native column types, and placing a second table on the same sheet. Show acquiring spreadsheetId, enabling Sheets API/authentication, sharing with a service account or using user OAuth, injecting the client, declaring keys, preparing metadata, running queries, and composing directCrud.

Demonstrate blanks/invalid cells, formula effective values, formula population left to Sheets, refresh behavior, metadata-backed movement handling, logical deletion, manual row preparation, and errors/recovery. Explain Google Sheets API credentials remain outside source control. Include exact official links and distinguish spreadsheet, sheet, native table, record key, metadata ID, and cell coordinates.

## Risks / Trade-offs

- Metadata is location-associated rather than a database key constraint. Explicit preparation, key validation, and targeted movement tests define the supported addressing behavior.
- Metadata operations have quotas and storage limits. Compact namespaced metadata and clear setup errors keep resource usage visible.
- Multi-table sheet rows make physical row deletion destructive. Logical deletion preserves unrelated table content at the cost of blank slots.
- Native formula behavior can differ by table setup. Report actual values and leave formula propagation to Sheets as requested.
- Network timeouts can leave append status uncertain. Expose indeterminate outcomes and recovery by supplied key, without automatic duplicate insertion.
- TypeScript Entry types cannot validate edited spreadsheet values. Runtime decoding errors include precise context.

## Migration Plan

Add the package and docs as an opt-in provider with no changes to existing spreadsheet contents on reads. Users create native tables and explicitly prepare metadata when enabling writes. Generated metadata is table-namespaced and removable through explicit maintenance tooling without changing cell values. Coordinate partial-predicate and provenance contracts with their active changes, preserving existing provider compatibility.

## References

- Native table schema and table-specific append operations are documented in the Google Sheets Tables guide. https://developers.google.com/workspace/sheets/api/guides/tables
- Metadata-associated reads, writes, clearing, and metadata storage limits are documented in the metadata guide. https://developers.google.com/workspace/sheets/api/guides/metadata
- DataFilter's alternatives are documented in the API reference. https://developers.google.com/workspace/sheets/api/reference/rest/v4/DataFilter
- Sparse value and empty-string semantics are documented in ValueRange. https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values#ValueRange
- Native UI setup steps are documented in Google Sheets Help. https://support.google.com/docs/answer/14239833?hl=en
