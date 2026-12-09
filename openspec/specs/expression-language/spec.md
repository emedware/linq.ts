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

The system SHALL extend `parsePredicate`, `parseObject`, `parseValue`, `parseJoinResult`, `parseGroupResult` (and scalar/join/group variants) with an explicit bindings scope mapping names to scalar values. A bare identifier matching a bound name lowers to a bound parameter; unmatched bare identifiers keep throwing the unsupported-free-identifier error.

#### Scenario: Bound identifier compiles, unbound still rejects
- **WHEN** parsing `where(u => u.age > k)` with scope `{ k: 5 }`
- **THEN** the IR is `age > DbAtom(5)`; without the scope it throws as today.
