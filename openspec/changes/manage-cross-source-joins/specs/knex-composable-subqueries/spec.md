# Knex composable subqueries delta

## MODIFIED Requirements

### Requirement: Subquery-backed join inners
The system SHALL accept a composed `KnexQueryable` (filtered, ordered, paged, joined, grouped) as a join inner in the same execution context by embedding its built query as an aliased subquery, qualifying `__outer/__inner` scope at every depth. A direct join with a different context SHALL fail before executing SQL and identify the explicit cross-source alternative.

#### Scenario: Join of filtered inner
- **WHEN** joining `users` to `orders.where(o => o.total > 100).take(10)` on userId in the same context
- **THEN** one statement with the inner subquery aliased executes and rows match the Array result.

#### Scenario: Unsafe native composition
- **WHEN** a direct Knex join receives an inner from a different client or transaction context
- **THEN** it errors before SQL execution, including when both contexts expose a table with the same name.
