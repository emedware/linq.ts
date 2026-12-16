# Spec Delta

## Purpose

Enable browser-local relational analytics through deferred LINQ queries executed by DuckDB WASM with explicit type and resource guarantees.

## ADDED Requirements

### Requirement: Injected connection and read-only relations

The provider SHALL query caller-prepared named tables and views through an injected asynchronous connection. It SHALL NOT create workers, load extensions, fetch files, or take ownership of the supplied database implicitly. Composition and inspection SHALL execute no statements. Writes and transaction controls SHALL NOT be exposed.

#### Scenario: Prepared dataset
- **WHEN** a caller registers data and creates a view before constructing a query root
- **THEN** the root queries that view without repeating ingestion or changing the connection ownership.

### Requirement: Parameterized expression translation

The provider SHALL translate comparisons, boolean combinations, arithmetic, literal string predicates, string transforms, null checks, coalesce, and conditionals from the shared expression grammar. Literal and bound values SHALL use parameters; identifier components SHALL be quoted separately. Unsupported expressions SHALL reject before execution.

#### Scenario: Untrusted value and identifier
- **WHEN** a filter value contains SQL syntax and a relation name contains quotation characters
- **THEN** both retain their intended value or identifier meaning without altering the statement.

#### Scenario: Binding snapshot
- **WHEN** a scalar binding changes in the outer scope after bind
- **THEN** execution uses the captured binding value.

### Requirement: Relational composition and result shapes

The provider SHALL support filters, computed scalar and flat-object projections, ordering chains, skip, take, distinct, concat, union, intersect, and except. Operator order SHALL be preserved using subqueries where necessary. Scalar projections SHALL unwrap and projected booleans SHALL decode as booleans.

#### Scenario: Window before filter
- **WHEN** a query takes an ordered window and then filters it
- **THEN** only rows within that window are filtered.

#### Scenario: Boolean scalar
- **WHEN** a query selects a comparison result
- **THEN** each result is a JavaScript boolean without internal marker fields.

### Requirement: Native joins and grouped aggregates

Same-context inner and left equality joins with scalar-column keys SHALL execute in the database, including filtered or paged inner queries. groupBy SHALL support scalar expression keys, count/sum/avg/min/max projections, and aggregate HAVING. Unmatched left-join inputs SHALL follow the shared null projection contract.

#### Scenario: Join a composed inner
- **WHEN** an ordered outer joins a filtered and paged inner relation
- **THEN** one SQL statement preserves the inner window and returns matching rows.

#### Scenario: Group and filter
- **WHEN** rows are grouped by a scalar expression and filtered by aggregate HAVING
- **THEN** one statement returns the expected key and aggregate values.

### Requirement: Terminal semantics

The provider SHALL implement materializers, count/longCount, sum/avg/min/max, any/all, and first/single/elementAt families using shared result and error semantics. Aggregate terminals SHALL respect paging. Empty sum SHALL return zero; empty average, minimum, and maximum SHALL follow the core empty-sequence contract.

#### Scenario: Window aggregate
- **WHEN** sum executes after ordering, skip, and take
- **THEN** it aggregates only the composed window.

#### Scenario: Cardinality failure
- **WHEN** single sees two rows
- **THEN** it raises the shared cardinality error after a bounded probe.

### Requirement: Arrow value fidelity

Result rows SHALL be plain JavaScript objects with scalar projections unwrapped. Nulls and booleans SHALL retain meaning. Big integers, decimals, temporal values, and nested Arrow values SHALL use documented decoding rules; unsupported or lossy conversions SHALL fail explicitly rather than silently round values.

#### Scenario: Unsafe aggregate count
- **WHEN** a count exceeds JavaScript safe integer range
- **THEN** the numeric terminal reports a range error instead of returning an imprecise count.

#### Scenario: Wide integer column
- **WHEN** a selected integer cannot be represented safely as a JavaScript number
- **THEN** the documented codec preserves the value or reports an explicit conversion error.

### Requirement: Batch iteration and cleanup

Async iteration SHALL consume result batches without materializing the complete result in JavaScript. Early return, cancellation, decoding failure, and execution failure SHALL release provider-created readers and prepared statements. Closing an iterator SHALL NOT close the caller-owned connection. Concurrent executions SHALL NOT corrupt a shared connection.

#### Scenario: Early break
- **WHEN** a caller breaks after the first row of a large result
- **THEN** the active reader and statement are released and the connection remains usable.

#### Scenario: Concurrent terminals
- **WHEN** two terminals execute through one injected connection
- **THEN** their executions are safely serialized or rejected explicitly before overlapping connection use.

### Requirement: Explicit unsupported operations

Arbitrary folds, nested collection flat-map, groupJoin, By-key set variants, defaultIfEmpty, and unordered positional-last behavior SHALL reject explicitly in the initial provider. range/repeat generation SHALL reject and empty SHALL return no rows without SQL. Cross-context joins SHALL use the existing opt-in boundary without implicit data transfer.

#### Scenario: Client collection join
- **WHEN** a query joins an in-memory collection without an enabled cross-source resolver
- **THEN** it rejects before executing SQL or transferring the collection.

### Requirement: Deferred SQL inspection and setup guidance

The provider SHALL expose SQL and ordered bindings without execution. Documentation SHALL explain worker/WASM asset setup, data registration using caller APIs, supported types, browser resource limits, file-access restrictions, iteration cleanup, and the supported-operation matrix.

#### Scenario: Inspect query
- **WHEN** a composed query with captured values is inspected
- **THEN** its SQL contains placeholders with separate bindings and executes no statements.

### Requirement: Independent provider entry points

This adapter SHALL conform to the shared provider-entrypoints capability for independent direct-access, synchronization-client, and server import graphs. Concrete public entries SHALL follow its design import-boundary mapping and pass packed runtime, declaration, and browser dependency checks.

#### Scenario: Isolated adapter consumption
- **WHEN** a consumer imports only the supported client, direct-provider, or server entry
- **THEN** its dependency graph contains only that role and permitted shared leaves, as defined by [provider-entrypoints](../../../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md).
