# query-materialization Specification

## Purpose

Terminal operations that materialize queries to rows, single rows, or fallback values.

## Requirements

### Requirement: ToArray materialization
The system SHALL provide `toArray()` returning all rows of the composed query as a Promise resolving to an array, preserving provider order, for array, Set, and generator roots on the in-memory provider.

#### Scenario: Full materialization
- **WHEN** running `from(users).where(u => u.age > 25).select(u => ({ name: u.name, age: u.age })).toArray()`
- **THEN** both providers resolve `[{ name: 'Bob', age: 30 }, { name: 'David', age: 35 }]`.

#### Scenario: Set root materialization
- **WHEN** running `from(new Set(users)).where(u => u.age > 25).select(u => u.name).toArray()`
- **THEN** the in-memory provider resolves the same rows as the array root.

### Requirement: First singleton
The system SHALL provide `first()` returning the first row of the composed query or `null` when empty.

#### Scenario: First match and empty first
- **WHEN** running `from(users).where(u => u.age > 30).first()` and `from(users).where(u => u.age > 100).first()`
- **THEN** results are the David row and `null` respectively on both providers; Knex uses a single `LIMIT 1` statement for the empty case.

### Requirement: DefaultIfEmpty fallback
The system SHALL provide `defaultIfEmpty(dft?)` returning a `Queryable<Entry>` / `SubQueryable<Entry>` that yields the source rows unchanged when non-empty, otherwise yields `[dft]` if provided or `[]` when omitted.

#### Scenario: Non-empty passes through
- **WHEN** running `from([1,2]).defaultIfEmpty(99).toArray()`
- **THEN** the result is `[1,2]` on both providers.

#### Scenario: Empty yields default then chains
- **WHEN** running `from(users).where(u => u.age > 100).defaultIfEmpty(fallback).select(u => u.name).toArray()`
- **THEN** the result is `[fallback.name]` on both providers; Knex uses a `LIMIT 1` probe then returns `[dft]` without running the full query.

#### Scenario: Empty without default stays empty
- **WHEN** running `from(users).where(u => u.age > 100).defaultIfEmpty().toArray()`
- **THEN** the result is `[]` on both providers.

#### Scenario: Fallback for empty query
- **WHEN** running `from(users).where(u => u.age > 100).defaultIfEmpty(fallbackUser)`
- **THEN** the chainable form returns `[fallbackUser]` from `.toArray()` on both providers (legacy scalar `await q.defaultIfEmpty(x)` migrates to `await q.defaultIfEmpty(x).first()`).
