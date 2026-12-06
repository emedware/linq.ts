# Tasks

## 1. Package, discovery, and decoding

- [x] 1.1 Add @linq.ts/google-sheets package/build/export wiring and an injected authenticated transport. Verify ESM/CJS/types, no credential coupling, fake transport error mapping, and safe read backoff versus uncertain-write handling.
- [x] 1.2 Implement deferred table-name lookup and native metadata discovery with stable IDs, current boundaries, footer exclusion, multiple tables per sheet, and schema validation. Verify from() makes zero requests, new rows appear on later terminals, and shared-sheet tables never include each other's data.
- [x] 1.3 Implement native column decoding for supported types, blank/null handling, contextual invalid-cell errors, and raw/shared-codec date behavior. Verify formatted versus effective values, trailing omitted cells, mixed columns, unsupported chips, and formula errors.
- [x] 1.4 Add package README and initial docs-site native table discovery/typing reference. Verify examples use native names/types without custom header rows, and explain authentication injection and broader ID/date policy boundaries.

## 2. Deferred query execution

- [x] 2.1 Build the deferred operation pipeline using existing memory query operators and shared predicates. Verify all applicable QuerySource methods, partial/function predicates, default/cardinality behavior, projections, aggregate/window semantics, and ordinary owner propagation.
- [x] 2.2 Implement execution-local input reuse, multi-table joins/grouping, materializers, and fetched-snapshot async iteration. Verify query parity against memory fixtures, fresh repeat terminals, early iteration exit, request counts, and compatible LQ examples.
- [x] 2.3 Integrate optional shared EFL provenance contracts where present without importing engines. Verify selecting either entity join side and scalar/plain projections preserve the corresponding provider result descriptors.
- [x] 2.4 Document local query execution and request/refresh behavior with executable docs-site snippets. Verify the examples and state that iteration uses fetched data without claiming cursor or snapshot-isolation guarantees.

## 3. Metadata identity and transport contracts

- [x] 3.1 Implement per-table logical/composite key validation and explicit prepareTable metadata registration/reconciliation. Verify duplicate/missing keys, empty tables, idempotent preparation, manually added rows, compact namespaces, metadata limits, and preservation of foreign metadata.
- [x] 3.2 Implement exact metadata-ID resolution and metadata-filtered row reads/writes. Verify missing/duplicate associations, key mismatches, row deletion before execution, and absence of cached-row-number fallback using a transport that moves rows between requests.
- [x] 3.3 Add opt-in real Sheets contract tests on a designated disposable spreadsheet for sparse null-skip/empty-clear semantics, preceding-row deletion, target deletion, table-only sorting, and side-by-side tables. Verify API behavior matches the addressing contract and explicitly report unsupported metadata/key movement instead of passing only mocks.
- [x] 3.4 Document preparation and maintenance, supported movement behavior, column-layout concurrency limitations, metadata quotas, and recovery from stale associations. Verify tutorial commands and error messages match the implemented API.

## 4. Table-local writes and formulas

- [x] 4.1 Add writable table roots and directCrud composition for insert/update/delete count and supported returning variants. Verify complete/safe keys, cardinality/full-table guards, object/function patches, affected-record counts, and capability rejection for unsupported upsert/mergeFrom.
- [x] 4.2 Implement sparse field updates addressed by row metadata, preserving unrelated cells and formatting. Verify null clears versus skipped fields, unchanged/formula cells, neighboring tables, and custom column order/offset fixtures.
- [x] 4.3 Implement tableId append with supplied keys and recoverable post-append metadata preparation. Verify insertion into the correct table, metadata attachment failure reporting, duplicate-key detection, and no blind append retry after ambiguous network completion.
- [x] 4.4 Implement logical deletion by clearing only record table cells, with tombstoned metadata reconciliation. Verify neighboring tables remain intact, reads skip the cleared record, missing targets never redirect, and new records do not reuse old metadata identities.
- [x] 4.5 Detect formula cells, read effective values, and reject ordinary formula overwrites. Verify native append formula behavior through the real contract suite and prove the provider issues no formula-copy/autofill requests when Sheets leaves a formula blank.
- [x] 4.6 Declare actual transaction/batch/version capabilities and structured partial/indeterminate write outcomes. Verify direct transaction, atomic EFL save, and versioned requests reject unsupported guarantees before mutation, while ordinary direct writes remain usable. Document write/formula/capability behavior with tested examples.

## 5. End-to-end setup tutorial

- [x] 5.1 Add docs-site /google-sheets/setup with native UI steps for creating headers/data, Format > Convert to table, table names, column type menus, and two tables on one sheet. Verify each step against current official UI documentation and include clear distinctions among spreadsheet, sheet, native table, keys, and metadata IDs.
- [x] 5.2 Complete access/authentication and provider usage sections covering spreadsheetId, service-account sharing or user OAuth, injected client, supplied keys, prepareTable, queries, inserts/updates/deletes, and manual maintenance. Verify tutorial snippets with test fixtures and the opt-in live setup.
- [x] 5.3 Add /google-sheets/provider reference, navigation/search, snippets, provider listings, installation guidance, and troubleshooting. Regenerate highlights and verify all links, blank/type errors, formula rules, raw date handling, metadata setup, and append recovery guidance.

## 6. Integration verification

- [x] 6.1 Run pnpm typecheck, provider tests, relevant core/direct/LQ regressions, package builds, and import/publish checks. Verify existing providers retain behavior and shared contracts stay engine-independent.
- [x] 6.2 Run docs-site highlight/check/build and visually inspect setup/provider pages. Verify the tutorial reaches a working native-table query and metadata-addressed write with clearly stated capabilities.
- [x] 6.3 Run openspec validate add-google-sheets-provider --strict and reconcile every scenario, including live metadata addressing evidence and remaining documented concurrency boundaries, before marking implementation complete.
