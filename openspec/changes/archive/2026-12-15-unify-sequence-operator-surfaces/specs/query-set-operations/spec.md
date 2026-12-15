# Spec Delta

## MODIFIED Requirements

### Requirement: Order-sensitive windows live in-memory only
The system SHALL expose `reverse`, `append`, `prepend`, `skipWhile`, `takeWhile`, `skipLast`, `takeLast`, `chunk`, `zip`, and `selectMany` on both query flavors. Memory queries SHALL implement them with existing semantics and plugin requirements, preserving flavor through composition. Remote providers SHALL preserve supported translations and explicitly reject unsupported operations without implicit materialization.

#### Scenario: Conditional window (memory)
- **WHEN** running `orderBy(age).skipWhile(u => u.age < 30).takeWhile(u => u.age < 40)` with required memory plugins enabled through either query flavor
- **THEN** the memory provider returns the contiguous window and subsequent operators retain that query flavor.

#### Scenario: Ordered reversal (SQL)
- **WHEN** running `orderBy(age).reverse()` on Knex
- **THEN** the `ORDER BY` chain flips direction in one statement; unordered reversal retains its explicit unsupported diagnostic.

#### Scenario: Unsupported remote sequence operation
- **WHEN** calling an unsupported sequence operator on Knex, MongoDB, IndexedDB, or Google Sheets
- **THEN** the method exists and throws an error identifying the operator and provider, with guidance to materialize and query locally; it does not fetch rows implicitly.

## ADDED Requirements

### Requirement: Sequence composition preserves execution flavor
Every supported sequence operator SHALL return the same query flavor as its input, including writable roots and derived queries. Same-element operators SHALL preserve element types; `chunk`, `zip`, and `selectMany` SHALL infer their resulting element types. Async terminals SHALL return promises and support async iteration; sync terminals SHALL return plain values.

#### Scenario: Operators survive ordinary async chaining
- **WHEN** each sequence operator is invoked on an async memory root and on derived `where` and `select` queries
- **THEN** its result supports further sequence composition, promise-returning terminals, and async iteration with equivalent rows to the sync query.

#### Scenario: Writable root has actual async results
- **WHEN** an async writable memory root uses `append`, `prepend`, `skipWhile`, `takeWhile`, `skipLast`, `takeLast`, `chunk`, or `zip`
- **THEN** the returned query has actual async terminals matching its declarations, including after another operator.

#### Scenario: Existing synchronous secondary inputs
- **WHEN** calling `zip` with an iterable or sync query, or `selectMany` with a selector returning one, on either memory query flavor
- **THEN** the operation preserves the outer query flavor and the existing secondary-input contract; support for async secondary sources or async callbacks is not added.

### Requirement: Sequence operators use iterable order without mutating sources
Memory sequence operators SHALL use source iteration order, including Set insertion order. Their results SHALL be query sequences without a uniqueness guarantee. `append` and `prepend` SHALL add result elements without modifying the backing collection. Composition SHALL remain deferred and retain existing one-shot iterable behavior.

#### Scenario: Set ordering and duplicates
- **WHEN** querying `new Set([3, 1, 2])` with `reverse`, `chunk(2)`, or `append(1)` using the required plugin
- **THEN** results are respectively `[2, 1, 3]`, `[[3, 1], [2]]`, and `[3, 1, 2, 1]`, and the original Set remains unchanged.

#### Scenario: Deferred generator composition
- **WHEN** composing sequence operators on a generator before terminal execution
- **THEN** composition does not consume it, and execution retains the existing single-pass behavior without adding memoization.
