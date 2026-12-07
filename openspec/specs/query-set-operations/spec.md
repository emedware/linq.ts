# query-set-operations Specification

## Purpose

Set combinators, order-sensitive windows and indexed projections with identical in-memory and SQL semantics.

## Requirements

### Requirement: Concatenation and set combinators
The system SHALL provide `concat(other)`, `union/intersect/except(other)` (value-equality dedup) and `unionBy/intersectBy/exceptBy(other, keySel)` plus `distinctBy(keySel)`, where each `other` accepts `SyncQuerySource<Entry> | Iterable<Entry>` (string excluded) on the in-memory provider.

#### Scenario: Union dedups across sources
- **WHEN** running `select(dept).union(select(dept))` over users
- **THEN** each department appears once on both providers; Knex emits `UNION` (not `UNION ALL` + client dedup).

#### Scenario: ExceptBy keyed difference
- **WHEN** running `users.exceptBy(managers, u => u.managerId)` style keyed difference
- **THEN** both providers return rows whose key is absent from the inner side.

#### Scenario: Set and generator other-sides
- **WHEN** running `from(users).union(new Set(more))`, `.intersect(genOf(more))`, `.except(new Set(more))` and the `By` variants
- **THEN** results equal the array-`other` results; on the in-memory provider a `has`-bearing inner side is probed instead of scanned.

### Requirement: Order-sensitive windows live in-memory only
The system SHALL provide `reverse()`, `skipWhile/takeWhile(pred)`, `skipLast/takeLast(n)`, `chunk(n)`, `zip(other, sel)` on `SyncQuerySource` (in-memory only). SQL providers expose no stubs for these — they are absent from `QuerySource`.

#### Scenario: Conditional window (memory)
- **WHEN** running `orderBy(age).skipWhile(u => u.age < 30).takeWhile(u => u.age < 40)`
- **THEN** the in-memory provider returns the contiguous window; Knex has no such method (compile error), not a runtime throw.

#### Scenario: Ordered reversal (SQL)
- **WHEN** running `orderBy(age).reverse()` on Knex
- **THEN** the `ORDER BY` chain flips direction (one statement). Unordered `reverse()` has no relational meaning and lives on `SyncQuerySource` only.

### Requirement: Keyed set operations use value equality, no custom comparer
The system SHALL NOT accept a custom `comparer` on `distinctBy/unionBy/intersectBy/exceptBy` or `groupBy/aggregateBy` — key equality is value equality (`stableKey` in-memory, column equality in SQL). Case-insensitive matching is a key-expression concern (`LOWER(col)`), not a JS closure.

#### Scenario: Keyed ops take plain keys
- **WHEN** running `from(names).distinctBy(n => n)` or `unionBy(other, r => r.k)`
- **THEN** both providers dedupe by key value; a second function argument is a type error, not a runtime `comparer is not supported` throw.
