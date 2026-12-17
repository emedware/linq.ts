# provider-google-sheets Specification

## Purpose

Lets applications query and edit Google Sheets native tables through shared LINQ/CUD contracts using native schema metadata and declared record identities.

## Requirements

### Requirement: Native table discovery

The provider SHALL treat one spreadsheet as a database and resolve from(tableName) using native table names, retaining stable table IDs internally. Multiple tables SHALL be supported on one sheet. Names, types, boundaries, and footer presence SHALL come from native metadata. Missing tables, duplicate/empty field names, or unsupported schemas SHALL fail explicitly. Query composition SHALL perform no I/O.

#### Scenario: Two tables share a sheet
- **WHEN** a sheet contains Users and Departments native tables
- **THEN** each is independently queryable by its table name without including neighboring cells, headers, or footers.

#### Scenario: Table grows
- **WHEN** records have been appended since a prior query
- **THEN** a fresh query uses current table boundaries and includes the new records.

### Requirement: Native type decoding

The provider SHALL decode native text, numeric, boolean, and dropdown columns using declared column metadata and unformatted effective cell values. Blank cells SHALL become null, and incompatible values or cell errors SHALL identify table, column, and cell context. Unspecified/mixed columns SHALL preserve supported native scalar values. Date/time decoding SHALL use shared/caller codecs or preserve native serial values without introducing a new global policy.

#### Scenario: Blank and invalid number
- **WHEN** a number column contains a blank cell and an incompatible text value
- **THEN** the blank decodes as null and the invalid value raises a contextual decoding error.

### Requirement: Deferred query parity

The provider SHALL expose the shared query surface by evaluating retrieved rows through existing memory query behavior. Applicable function and partial predicates, joins, grouping, ordering, windows, aggregates, materializers, and iteration SHALL retain shared semantics. A terminal SHALL read fresh data by default. Local execution SHALL NOT imply row-by-row network streaming or transactional read isolation.

#### Scenario: Filter and aggregate
- **WHEN** a query filters with a partial object, orders, pages, and counts matching rows
- **THEN** the result matches the equivalent memory query and composition makes no API requests.

#### Scenario: Cross-table join
- **WHEN** Users joins Departments in the configured spreadsheet
- **THEN** the joined rows equal the corresponding memory query with each table decoded according to its own schema.

### Requirement: Declared key and row metadata addressing

Writable tables SHALL declare complete logical keys with supplied values. Rows SHALL be addressed for updates/deletions using prepared table-scoped developer metadata. Missing/duplicate keys, ambiguous/missing metadata, and key mismatches SHALL reject without falling back to cached row numbers. Metadata preparation SHALL be explicit and repeatable, preserving unrelated metadata and cells.

#### Scenario: Preceding row deleted
- **WHEN** a prepared target row moves because another preceding sheet row is deleted between its read and metadata-addressed write
- **THEN** the write targets its associated metadata location rather than the old row number.

#### Scenario: Target row deleted
- **WHEN** the target row and its metadata disappear before the write
- **THEN** the operation reports a missing target and never writes to the row that replaced its former position.

#### Scenario: Manual row requires preparation
- **WHEN** a human adds a record without provider metadata
- **THEN** it remains readable and must pass explicit identity/metadata preparation before metadata-addressed updates or deletion.

### Requirement: Table-local CUD writes

Writable roots SHALL support direct-engine composition and count/returning variants for supported inserts, updates, and deletes. Inserts SHALL append to the identified native table with supplied keys. Updates SHALL write changed fields only. Deletes SHALL clear the record's table cells as a logical deletion without deleting the whole sheet row. Other tables, unrelated cells, formatting, and metadata SHALL be preserved.

#### Scenario: Append to identified table
- **WHEN** inserting into Users while Departments shares its sheet
- **THEN** the provider appends through the Users native table identity and includes the new record in later reads.

#### Scenario: Delete beside another table
- **WHEN** deleting a Users record sharing its sheet row with Departments data
- **THEN** only that Users record is cleared and Departments remains unchanged.

### Requirement: Formula preservation

Queries SHALL expose formula effective values. Ordinary patches SHALL reject attempts to overwrite detected formula cells and SHALL preserve formulas in untouched fields. Inserts SHALL rely on Sheets' own formula propagation and SHALL NOT copy or synthesize formulas. Providers SHALL report actual resulting formula values when reliably available, and SHALL NOT fabricate them.

#### Scenario: Update ordinary field
- **WHEN** a record includes a formula-derived total and its name is updated
- **THEN** the total formula remains intact and reads return the calculated value.

#### Scenario: Formula not propagated
- **WHEN** Sheets appends a row without populating a formula column
- **THEN** the provider leaves it blank and does not manufacture a formula.

### Requirement: Explicit write capability boundaries

The provider SHALL advertise only supported CUD/transaction/version capabilities. Metadata addressing SHALL NOT be presented as conditional version checking, isolation, or rollback. Unsupported commands and guarantees SHALL reject before mutation. Concurrent schema changes and metadata preparation requirements SHALL be documented. Ambiguous append responses SHALL NOT trigger blind automatic retries.

#### Scenario: Versioned write requested
- **WHEN** a wrapper requires atomic version comparison or an engine requires an unsupported atomic save scope
- **THEN** the operation fails capability validation before mutation.

#### Scenario: Interrupted insertion
- **WHEN** the transport cannot determine whether an append completed
- **THEN** it reports an indeterminate outcome and does not automatically append another copy.

### Requirement: Provider setup tutorial

Docs-site SHALL include a tutorial covering Google API access, injected authentication, spreadsheet identity, native table creation/naming, column type menus, logical key declaration, metadata preparation, queries, CUD writes, human maintenance, and capability limits. It SHALL show several tables per sheet, formula behavior, blanks/errors, and contextual troubleshooting.

#### Scenario: User defines their first table
- **WHEN** a user follows the tutorial to create headers/data, uses Format then Convert to table, names it Users, and sets column types
- **THEN** the documented provider setup discovers that native table and executes its first query without custom schema rows or an A:B property grid.

### Requirement: Scheduled transport requests

The built-in fetch transport SHALL support shared request scheduling for discovery, reads, metadata operations, and writes. A scheduled request SHALL have one retry owner across provider and transport layers. Custom injected transports SHALL be supported through explicit scheduling wrappers and retain documented ownership behavior.

#### Scenario: Discovery and grid reads share admission
- **WHEN** several provider instances use the same configured scheduler and quota scope
- **THEN** their actual discovery and grid-read attempts share the same read budget.

#### Scenario: Provider uses scheduled fetch transport
- **WHEN** both the provider and its fetch transport encounter a quota error on one logical read
- **THEN** retry attempts follow one scheduler policy without multiplication across layers.

#### Scenario: Write waits for capacity
- **WHEN** a definite unsent write is queued because its write budget is exhausted
- **THEN** its promise remains pending until capacity, cancellation, deadline, or a terminal failure.
