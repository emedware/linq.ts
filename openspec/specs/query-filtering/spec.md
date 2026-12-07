# query-filtering Specification

## Purpose

Predicate filtering over collections and tables with identical local and remote row semantics.

## Requirements

### Requirement: Single and chained where filtering
The system SHALL provide `where(predicate)` returning rows satisfying the predicate; chained `where()` calls compose conjunctively in order.

#### Scenario: Filter by age
- **WHEN** running `from(users).where(u => u.age > 25).toArray()` over 4 users
- **THEN** both providers return Bob and David only.

#### Scenario: Chained predicates compose
- **WHEN** running `from(users).where(u => u.age > 20).where(u => u.name.startsWith('A')).toArray()`
- **THEN** both providers return Alice only, and Knex emits one statement with conjoined conditions.

### Requirement: Empty source handling
The system SHALL return an empty array when the source is empty regardless of predicates.

#### Scenario: Empty array source
- **WHEN** running `from([]).where(() => true).toArray()`
- **THEN** the result is `[]` on both providers.

### Requirement: Partial-object read predicate contract
Unary query predicates SHALL accept `((entry: Entry) => boolean) | Partial<Entry>` across memory, Knex, and IndexedDB. Partial objects SHALL AND their own enumerable string fields, omit undefined values, and match null only to null. Empty or undefined-only objects SHALL match every row. Existing function behavior SHALL be preserved.

#### Scenario: Conjoined fields
- **WHEN** where receives `{ name: 'Ada', active: true, age: undefined }`
- **THEN** only rows matching name and active are returned on each provider.

#### Scenario: Null and empty matches
- **WHEN** where receives `{ managerId: null }`, `{}`, or `{ id: undefined }`
- **THEN** the first matches only null manager IDs and the latter two match every row.

### Requirement: Partial filtering composition and values
Partial where predicates SHALL retain deferred execution and match the current entry shape after projection or grouping. Local structured values SHALL use existing value equality. SQL SHALL parameterize supported values and reject unsupported comparisons explicitly. Literal field names SHALL remain literal. Match inputs SHALL be captured at composition time.

#### Scenario: Projected field
- **WHEN** a query projects `{ label: u.name }` then filters with `{ label: 'Ada' }`
- **THEN** it filters the projected label correctly on all three providers.

#### Scenario: Object mutated later
- **WHEN** a caller composes where with a partial object then changes its fields before executing
- **THEN** the composed query retains the original matching values.

#### Scenario: Provider lowering
- **WHEN** a partial predicate is composed for SQL or IndexedDB
- **THEN** composition performs no I/O, SQL uses bindings, and eligible IndexedDB equality conditions retain key-range optimization and residual matching.

### Requirement: Synchronous predicate helper parity
Synchronous skipWhile and takeWhile SHALL accept partial objects wherever those helpers are exposed. Existing prefix semantics SHALL be preserved. Grouped and client-evaluated sequences SHALL support the same applicable predicate forms.

#### Scenario: Prefix helpers
- **WHEN** rows have active values true, true, false, true and a helper receives `{ active: true }`
- **THEN** takeWhile returns the first two rows and skipWhile returns the last two rows.

### Requirement: Predicate documentation
The docs site SHALL document all partial-enabled methods, function alternatives, conjunction, undefined/null/empty semantics, capture timing, value comparison limits, default arguments, and provider execution behavior. Examples SHALL cover memory, Knex, and IndexedDB, plus synchronous helpers and derived queries.

#### Scenario: Reader looks up partial predicates
- **WHEN** a reader searches for partial or object predicates and opens filtering documentation
- **THEN** the reader finds the complete method inventory and linked examples for element access, quantifiers, counts, and provider limitations.
