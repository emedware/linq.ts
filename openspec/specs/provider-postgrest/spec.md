# provider-postgrest Specification

## Purpose

Enable read-only deferred LINQ queries over PostgREST resources with explicit HTTP translation and pagination guarantees.

## Requirements

### Requirement: Deferred read-only roots

The provider SHALL expose asynchronous read-only roots for named exposed resources. Composition and inspection SHALL perform no network requests. Re-executing a terminal SHALL issue a fresh read. Writable roots and transaction APIs SHALL NOT be exposed.

#### Scenario: Compose and execute twice
- **WHEN** a filtered resource query is composed, inspected, and materialized twice
- **THEN** composition and inspection send no requests and each materialization reads the service anew.

### Requirement: Supported filter grammar

The provider SHALL translate scalar-column comparisons to literal or bound scalar values, null checks, and nested conjunction, disjunction, and negation. Partial-object predicates SHALL retain shared validation. Values SHALL be escaped for PostgREST grammar before URL encoding; unsupported expressions SHALL reject before requests.

#### Scenario: Grammar characters remain data
- **WHEN** a bound string contains commas, parentheses, quotes, and operator-like text
- **THEN** only the intended literal is matched and the request structure is unchanged.

#### Scenario: Unsupported arithmetic predicate
- **WHEN** a predicate compares a computed arithmetic expression
- **THEN** execution rejects before network I/O and identifies the unsupported expression.

### Requirement: Field projection and ordering

The provider SHALL support scalar field selection, flat object projections of fields with aliases, and column ordering with thenBy chains. It SHALL preserve scalar result shapes and hidden pagination keys. Computed or nested projections SHALL reject before requests.

#### Scenario: Alias and scalar
- **WHEN** a query selects a renamed field or a single field
- **THEN** the returned value has exactly the requested object or scalar shape.

### Requirement: Order-preserving composition

The provider SHALL preserve operator order. It SHALL support filters followed by column ordering, field projection, and a normalized skip/take window. Shapes requiring an unavailable subquery SHALL reject before I/O rather than reorder operators.

#### Scenario: Filter after paging
- **WHEN** a query applies take before a new filter
- **THEN** it rejects before I/O instead of filtering before the window.

### Requirement: Complete paged reads

Materialization and iteration SHALL traverse server-capped pages within the requested window using response ranges. Multi-page reads SHALL require configured unique tie-breaker columns and use them for deterministic ordering. Missing range metadata or non-progressing pages SHALL fail explicitly. Pagination SHALL NOT claim snapshot isolation.

#### Scenario: Server caps rows
- **WHEN** a stable dataset exceeds the server page limit and unique ordering keys are configured
- **THEN** materialization returns the full requested window without duplicates or silent truncation.

#### Scenario: No safe ordering keys
- **WHEN** a query needs another page but has no configured unique ordering keys
- **THEN** it raises a pagination configuration error rather than returning a partial result as complete.

### Requirement: Counts and bounded terminals

The provider SHALL support exact count, any, first/firstOrDefault, single/singleOrDefault, and elementAt/elementAtOrDefault with shared empty and cardinality behavior. Counts SHALL reflect the composed window, not the unwindowed total. Probes SHALL request at most the needed rows across capped pages.

#### Scenario: Windowed count
- **WHEN** a filtered query skips two rows and takes three
- **THEN** count is the remaining matching cardinality capped at three.

#### Scenario: Two-row single probe
- **WHEN** single executes against two matching rows with a server page size of one
- **THEN** it detects the second row and reports the shared cardinality error.

### Requirement: Transport and failure boundaries

The provider SHALL accept caller-supplied transport and execution-time headers. It SHALL preserve HTTP status and service error codes in failures, support cancellation, redact credentials from inspection, and stop pagination after iterator return. Authentication failures SHALL propagate as failures rather than empty/default results.

#### Scenario: Token rotation
- **WHEN** an authentication header changes between two terminal executions
- **THEN** each execution uses the current supplied header.

#### Scenario: Stop and fail
- **WHEN** an iterator is closed or a page request fails authentication
- **THEN** no next page is requested and failures are not converted into rows or defaults.

### Requirement: Explicit capability limits

Joins, relation embedding, grouping, aggregate selectors, set operations, range/repeat generation, and arbitrary JavaScript evaluation SHALL reject explicitly in this initial provider. empty SHALL return no rows without I/O. Cross-context joins SHALL retain the existing opt-in resolver boundary without advertising remote pushdown.

#### Scenario: Unsupported join
- **WHEN** two resources are joined without an enabled cross-source resolver
- **THEN** the operation fails before requests and does not invent a relationship or download either resource.

### Requirement: Inspection and documentation

The provider SHALL offer deferred request-plan inspection with resource, encoded query parameters, paging strategy, and terminal intent, excluding authentication secrets. Documentation SHALL cover setup, CORS-exposed response headers, row-level authorization, unique paging keys, capabilities, and explicit local materialization.

#### Scenario: Inspect a paged request
- **WHEN** a bound filtered query is inspected
- **THEN** the plan explains its request and pagination behavior without contacting the service or exposing credentials.
