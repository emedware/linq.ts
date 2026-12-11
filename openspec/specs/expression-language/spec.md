# expression-language Specification

## Purpose

The translatable expression surface shared by predicates, selectors, keys and aggregates.

## Requirements

### Requirement: Comparison and arithmetic operators

The system SHALL translate `=, !=, <, >, <=, >=` and `+, -, *, /, %` over columns, literals and nested sub-expressions with bound parameters and no value interpolation. The expression language is JS-compatible: each fragment parses as an `acorn` `ecmaVersion: 2020` expression fragment (the surface the expression grammar in `grammar-def.ts` derives from).

#### Scenario: Nested arithmetic predicate

- **WHEN** querying `where(u => u.age > 18 && (u.name.startsWith('A') || u.salary + 1000 > 60000))`
- **THEN** Knex emits bound parameters and returns the same rows as the Array provider.

### Requirement: String boolean null operators

The system SHALL translate `toUpperCase/toLowerCase/startsWith/endsWith/contains/concat/replace/substring/indexOf/length/trim`, boolean `&&, ||, !`, `isEmpty/isNullOrEmpty/isNull/isNotNull/like`, null-coalescing `??` and ternary `?:`, plus `Math.floor/ceil/round/abs`. These are the call/operator names the expression grammar highlights.

#### Scenario: Computed flag and null fallback

- **WHEN** selecting `(u) => ({ name: u.name.toUpperCase(), bonus: u.salary * 1.1, flag: u.age >= 18 })` and filtering `u.managerId == null`
- **THEN** rows carry computed values with boolean markers round-tripped, and null checks compile to `IS NULL`.

### Requirement: Parse entry points
The system SHALL expose `parsePredicate`, `parseObject`, `parseValue`, `parseJoinResult`, `parseGroupResult` converting lambda source to a `DbValue` tree, rejecting free closure identifiers and unsupported AST shapes with explicit errors.

#### Scenario: Closure capture rejected
- **WHEN** parsing `where(u => u.name === evil)` where `evil` is a closure local
- **THEN** parsing throws an unsupported-free-identifier error rather than compiling it as a column.

### Requirement: Parse entry points accept a bindings scope

The system SHALL extend `parsePredicate`, `parseObject`, `parseValue`, `parseJoinResult`, `parseGroupResult` (and scalar/join/group variants) with an explicit bindings scope mapping names to supported scalar values or collection snapshots. A bare scalar identifier matching a bound name lowers to a bound parameter; collection bindings are accepted only as membership receivers. Unmatched bare identifiers keep throwing the unsupported-free-identifier error.

#### Scenario: Bound identifier compiles, unbound still rejects
- **WHEN** parsing `where(u => u.age > k)` with scope `{ k: 5 }`
- **THEN** the IR is `age > DbAtom(5)`; without the scope it throws as today.

#### Scenario: Collection used as a scalar
- **WHEN** parsing a projection returning a collection binding directly or comparing a column to the collection
- **THEN** composition rejects with a collection-context diagnostic.

### Requirement: Scalar collection membership

The expression language SHALL support inline scalar arrays such as `[1, 2, 3].includes(value)` without `.bind()`, and `ids.includes(value)` for bound arrays and `ids.has(value)` for bound Sets, each with exactly one scalar-expression argument. Membership SHALL produce a boolean in predicates and projections on memory, sync, Knex, IndexedDB, and Sheets roots. Duplicate values MUST NOT duplicate result rows. Null matches only an explicit null element; supported non-null values use JavaScript membership equality within the same scalar type.

#### Scenario: Array and Set membership
- **WHEN** filtering with `.bind({ ids }).where(u => ids.includes(u.id))` or the equivalent Set `has` call
- **THEN** only matching rows are returned, once per source row, on every provider for equivalent typed data.

#### Scenario: Empty collection and null
- **WHEN** evaluating membership against an empty collection, or testing null against collections with and without null
- **THEN** empty membership is false, and null membership is true exactly when null is present.

#### Scenario: Negation and projected booleans
- **WHEN** projecting membership or negating it for a nullable field
- **THEN** the result is always a boolean and negation complements membership, including null rows.

### Requirement: Membership receiver validation

Remote composition SHALL reject unbound receivers, row-valued collection receivers, mismatched array/Set methods, and calls with extra arguments. It MUST NOT infer membership solely from a method name or change existing string and terminal contains semantics. Inline array literals SHALL lower to the same membership IR without explicit bindings. Literal elements must be scalar constants or explicitly bound scalar values; holes, spreads, row-dependent elements, and nested collections SHALL reject. Set constructors remain outside the translatable membership surface.

#### Scenario: Unsupported membership forms
- **WHEN** remotely composing an unbound `ids.includes(u.id)`, a bound array `.has(u.id)`, a row-array call, or `.includes(u.id, 1)`
- **THEN** composition throws an explicit diagnostic before executing a remote query; unbound names retain the binding hint.

#### Scenario: Immediate array membership
- **WHEN** composing `.where(u => [1, 2, 3].includes(u.id))` or the corresponding LQ expression
- **THEN** membership translates without `.bind()` and returns the same results on every provider.
