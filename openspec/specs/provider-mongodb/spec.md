# provider-mongodb Specification

## Purpose

Enable read-only deferred LINQ execution through MongoDB aggregation with explicit document semantics and cursor ownership.

## Requirements

### Requirement: Deferred read-only collection roots

The provider SHALL expose asynchronous read-only roots for named collections using a caller-supplied database handle. Composition and inspection SHALL perform no I/O. Each terminal SHALL create a fresh read execution. The provider SHALL NOT close the caller client or expose writes, transaction controls, or mutating pipeline stages.

#### Scenario: Repeat query
- **WHEN** a collection query is composed and materialized twice
- **THEN** composition sends no commands and the two terminals each perform a fresh read.

### Requirement: Safe expression translation

The provider SHALL translate scalar-field comparisons, nested boolean expressions, arithmetic, literal string predicates, null checks, coalesce, and conditionals. Partial-object predicates and bind snapshots SHALL follow shared rules. User values SHALL remain literals, including strings beginning with dollar signs. Unsupported expressions SHALL reject before commands.

#### Scenario: Operator-looking value
- **WHEN** a bound string begins with $ or resembles an aggregation expression
- **THEN** it is treated as literal data and cannot change the pipeline.

#### Scenario: Literal string search
- **WHEN** a startsWith or includes argument contains regular-expression metacharacters
- **THEN** matching treats those characters literally.

### Requirement: Missing fields and scalar schema

The provider SHALL require a declared schema for queried scalar field paths and normalize missing declared fields to null for query evaluation and projected fields. Raw document materialization SHALL preserve missing properties. Scalar declarations SHALL reject incompatible array or object values during execution rather than use MongoDB implicit array matching.

#### Scenario: Missing and null
- **WHEN** a declared optional field is absent in one document and explicitly null in another
- **THEN** null checks and coalesce treat both as null, while raw documents preserve their original shape.

#### Scenario: Unexpected array
- **WHEN** a declared numeric scalar contains an array in a scanned document
- **THEN** execution reports a contextual type error instead of matching an array element.

### Requirement: Projection ordering and windows

The provider SHALL support scalar and flat-object computed projections, column ordering chains, skip, and take. It SHALL preserve operator order and avoid leaking internal fields. Explicit projections SHALL omit _id unless selected. Ordering of nulls SHALL be documented; equal-key order SHALL remain unspecified without an explicit tie-breaker.

#### Scenario: Project after window
- **WHEN** an ordered and paged query selects a renamed field
- **THEN** the result contains exactly the requested fields from the original window.

#### Scenario: Scalar projection
- **WHEN** a query selects one scalar expression
- **THEN** materialization yields scalar values rather than wrapper documents.

### Requirement: Grouping and terminal aggregates

The provider SHALL support scalar expression group keys, grouped count/sum/avg/min/max, and aggregate HAVING. Count, sum, avg, min, and max terminals SHALL respect the composed window and core empty-sequence behavior. Grouped and terminal aggregates SHALL execute in the database without downloading source documents for evaluation.

#### Scenario: Windowed count
- **WHEN** count follows a skip/take window
- **THEN** it counts only the rows remaining in that window.

#### Scenario: Grouped HAVING
- **WHEN** a group projection filters on aggregate count
- **THEN** the database returns only qualifying groups.

### Requirement: Native equality joins

The provider SHALL support same-database same-context inner and left joins with scalar-column equality keys and flat projections. Composed inner filters and windows SHALL retain their scope. Missing join keys SHALL use declared null normalization. Cross-context inputs SHALL use the existing resolver boundary; remote transfer SHALL NOT be advertised.

#### Scenario: Paged inner lookup
- **WHEN** an outer collection joins a filtered and paged inner query
- **THEN** the inner window is applied before matching each outer row, preserving uncorrelated inner semantics.

#### Scenario: Unmatched outer
- **WHEN** a left join has no matching inner document
- **THEN** the result follows the shared null projection contract.

### Requirement: Bounded probes and cursor lifecycle

The provider SHALL support any/all and first/single/elementAt families with shared cardinality behavior and bounded probes where applicable. Async iteration SHALL use a database cursor without full JavaScript buffering. Iterator return, cancellation, and errors SHALL close provider-created cursors and preserve caller client ownership.

#### Scenario: Early break
- **WHEN** iteration stops after the first row
- **THEN** the cursor closes and the client remains usable.

#### Scenario: Single probe
- **WHEN** single encounters a second row
- **THEN** it closes the cursor and reports the shared cardinality error.

### Requirement: BSON result fidelity

Raw reads SHALL preserve driver-native BSON values such as ObjectId, Date, Long, and Decimal128 without JSON round-tripping. Numeric terminals SHALL convert only safely representable results and reject incompatible or unsafe values. BSON-specific comparisons beyond declared supported scalar types SHALL reject before commands.

#### Scenario: ObjectId survives
- **WHEN** a raw document with an ObjectId is materialized
- **THEN** its identity value retains the driver-native representation.

#### Scenario: Unsafe number
- **WHEN** a numeric aggregate cannot be safely represented under the documented numeric policy
- **THEN** execution reports a conversion error instead of silently rounding.

### Requirement: Explicit capability limits

Set operations, distinct, By-key operations, groupJoin, nested collection flat-map, defaultIfEmpty, arbitrary folds, and range/repeat generation SHALL reject explicitly in this initial provider. empty SHALL return no rows without commands. No unsupported operator SHALL silently fetch documents for local evaluation.

#### Scenario: Unsupported set operation
- **WHEN** a query requests union or distinct
- **THEN** it rejects before database commands and explains explicit materialization as the local alternative.

### Requirement: Pipeline inspection and provider documentation

The provider SHALL expose deferred collection and pipeline inspection without executing commands or exposing credentials. Documentation SHALL cover schema declarations, BSON codecs, null and missing fields, indexes and lookup costs, cursor cleanup, setup, and the supported-operation matrix.

#### Scenario: Inspect pipeline
- **WHEN** a grouped joined query is inspected
- **THEN** the plan describes its collection and stages without contacting the database.
