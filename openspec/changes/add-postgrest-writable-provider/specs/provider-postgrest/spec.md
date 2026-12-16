# Spec Delta

## MODIFIED Requirements

### Requirement: Deferred read-only roots

The provider SHALL expose asynchronous read-only roots for named exposed resources. Composition and inspection SHALL perform no network requests. Re-executing a terminal SHALL issue a fresh read. Writable roots and transaction APIs SHALL NOT be exposed. The provider SHALL additionally expose opt-in writable roots (see Writable resource roots) without changing `from()` read-only semantics.

#### Scenario: Compose and execute twice
- **WHEN** a filtered resource query is composed, inspected, and materialized twice
- **THEN** composition and inspection send no requests and each materialization reads the service anew.

### Requirement: Explicit capability limits

Joins, relation embedding, grouping, aggregate selectors, set operations, range/repeat generation, and arbitrary JavaScript evaluation SHALL reject explicitly in this initial provider. empty SHALL return no rows without I/O. Cross-context joins SHALL retain the existing opt-in resolver boundary without advertising remote pushdown. Write shapes without a well-defined single-request mapping SHALL likewise reject explicitly before I/O.

#### Scenario: Unsupported join
- **WHEN** two resources are joined without an enabled cross-source resolver
- **THEN** the operation fails before requests and does not invent a relationship or download either resource.

## ADDED Requirements

### Requirement: Writable resource roots

The provider SHALL expose opt-in writable roots for named resources whose write verbs and lq writes execute normalized CUD (`insert`/`update`/`delete`/`upsert`, and `deleteFrom`/`mergeFrom` where a single-request mapping is well-defined) with the same count/row outcomes as other providers for equivalent commands. Writable roots SHALL require declared stable keys; targeted writes on unkeyed resources SHALL reject explicitly before any request.

#### Scenario: Insert then query round-trip
- **WHEN** rows are inserted via a writable root and the resource is then read via `from()`
- **THEN** the queried rows equal the inserted rows under declared resource mapping

#### Scenario: Keyed update and delete
- **WHEN** update/delete commands match by declared key columns
- **THEN** exactly the matched rows change or are removed, and unmatched commands report zero without side effects

#### Scenario: Unkeyed write rejected
- **WHEN** a targeted write is attempted on a resource without declared stable keys
- **THEN** execution rejects before network I/O naming the missing key declaration

#### Scenario: Whole-table guard parity
- **WHEN** an unguarded whole-resource update/delete is attempted
- **THEN** shared write-allowed guards reject it exactly as on other providers unless explicit opt-in options are supplied

### Requirement: Write request mapping and returning results

Writable execution SHALL map each command to one PostgREST request (bulk insert as one array request, patch/delete by compiled key filters, upsert via merge-duplicates resolution with declared conflict target) and SHALL return affected counts and, where requested, affected row snapshots from representation responses. Counts that cannot be proven from the response SHALL reject explicitly rather than be estimated.

#### Scenario: Bulk insert is one request
- **WHEN** multiple rows are inserted in one command
- **THEN** exactly one request with an array body is sent and per-request atomicity applies to the whole array

#### Scenario: Returning representation
- **WHEN** a write executes with returning rows
- **THEN** returned snapshots reflect post-write rows (insert/update/upsert) or pre-write matched rows (delete) per shared returning semantics

#### Scenario: Upsert by declared keys
- **WHEN** upsert targets rows matching declared conflict keys
- **THEN** existing rows are updated and missing rows inserted in one request, with representation returned

### Requirement: Per-request atomicity and transaction limits

The provider SHALL NOT expose cross-request transactions: `beginTransaction`/`beginScopedTransaction` SHALL reject explicitly at begin because each PostgREST HTTP request commits independently. Single-request writes SHALL rely on PostgreSQL request atomicity (all-or-nothing within the request). Multi-operation batches spanning requests SHALL NOT be executed or simulated; callers needing whole-batch atomicity use the cache adapter RPC boundary instead.

#### Scenario: Transaction begin rejects explicitly
- **WHEN** application code begins a transaction on the PostgREST provider
- **THEN** it rejects before any request, naming per-request atomicity as the limit

#### Scenario: Failed bulk request applies nothing
- **WHEN** a bulk insert request fails mid-array (constraint violation)
- **THEN** no rows from that request persist and the typed HTTP error propagates

### Requirement: Write transport and ownership boundaries

Writable execution SHALL reuse the injected fetch transport and execution-time headers, SHALL preserve HTTP status/service error codes in typed failures, SHALL support cancellation, SHALL NOT mutate caller-owned row objects passed to writes, and SHALL share provider owner/context so cross-context write targets reject explicitly before I/O.

#### Scenario: Auth failure propagates on write
- **WHEN** a write request receives an authentication/authorization failure
- **THEN** the typed error propagates and no count/rows are fabricated

#### Scenario: Caller rows not mutated
- **WHEN** rows are passed to insert/upsert
- **THEN** caller objects are unchanged after execution, including server-generated key values remaining in returned representations only

### Requirement: Independent provider entry points

This adapter SHALL conform to the shared provider-entrypoints capability for independent direct-access, synchronization-client, and server import graphs. Concrete public entries SHALL follow its design import-boundary mapping and pass packed runtime, declaration, and browser dependency checks.

#### Scenario: Isolated adapter consumption
- **WHEN** a consumer imports only the supported client, direct-provider, or server entry
- **THEN** its dependency graph contains only that role and permitted shared leaves, as defined by [provider-entrypoints](../../../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md).
