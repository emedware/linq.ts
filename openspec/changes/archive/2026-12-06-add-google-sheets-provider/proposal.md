# Proposal

## Why

Applications should query and edit Google Sheets native tables through the existing LINQ and CUD surfaces while people can maintain the same data in Sheets. Native table names/types and developer metadata provide a useful schema and identity-addressing foundation without custom spreadsheet header conventions.

## What Changes

- Add a Google Sheets provider with one spreadsheet as its database and native tables as query roots, supporting several tables per sheet.
- Discover table names, stable table IDs, column names/types, ranges, and optional footers directly from Sheets metadata.
- Execute deferred queries by reading table data and reusing the memory query pipeline, including partial predicates and supported joins/aggregates/materializers.
- Support direct CUD insertion and metadata-addressed updates/deletions using declared logical keys, with explicit preparation for record metadata.
- Decode blanks as null and report invalid cell values with their table/column/cell context. Expose raw date/time values or reuse caller/shared codecs without establishing a provider-specific date policy.
- Preserve formulas on ordinary updates and rely solely on Sheets for formula population when appending records.
- Add a docs-site tutorial showing native table creation, column setup, access configuration, key declaration, metadata preparation, reads, and writes.

## Capabilities

### New Capabilities

- `provider-google-sheets`: Native-table schema discovery, deferred query execution, metadata-addressed CUD, capability boundaries, and setup documentation.

### Modified Capabilities

## Impact

A new @linq.ts/google-sheets package, provider/source/transport/mapping modules, fake-transport tests and opt-in real Sheets contract tests, workspace build/import integration, and docs-site navigation/snippets/tutorials. The provider imports shared core contracts and remains independent of CUD engines. ID generation and cross-provider date/time policy remain separate work. Metadata addressing does not supply compare-and-swap or arbitrary rollback, so the provider will advertise only capabilities it can enforce. No Apps Script or locking service is required by this change.
