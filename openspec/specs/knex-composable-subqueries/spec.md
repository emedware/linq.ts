# knex-composable-subqueries Specification

## Purpose

Arbitrary query composition over subqueries so joins and set ops nest like IQueryable.

## Requirements

### Requirement: Subquery-backed join inners
The system SHALL accept any `KnexQueryable` (filtered, ordered, paged, joined, grouped) as a join inner by embedding its built query as an aliased subquery, qualifying `__outer/__inner` scope at every depth.

#### Scenario: Join of filtered inner
- **WHEN** joining `users` to `orders.where(o => o.total > 100).take(10)` on userId
- **THEN** one statement with the inner subquery aliased executes and rows match the Array result; the current explicit reject for filtered inners is removed.

### Requirement: Group-then-join and set-op composition
The system SHALL support `groupBy(...).join(...)` and set-op sides that are themselves composed queries via nested subqueries.

#### Scenario: Grouped stats joined to departments
- **WHEN** running `groupBy(dept).join(departments, ...)` style composition
- **THEN** a single nested statement executes and unmatched groups follow left-join null-extension.
