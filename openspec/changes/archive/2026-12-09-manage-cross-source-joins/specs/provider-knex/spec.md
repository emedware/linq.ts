# Knex provider delta

## MODIFIED Requirements

### Requirement: Corrected limitations and dialect support
The system SHALL support expression group keys, with SQLite as the primary dialect and PostgreSQL, MySQL, MSSQL and Oracle on a best-effort basis. Filtered and ordered inners in a shared execution context SHALL follow the composable subquery requirements. Direct joins with in-memory rows and unsupported expressions such as deeply nested key-derived expressions SHALL produce explicit errors.

#### Scenario: Stale limitation retired
- **WHEN** grouping by `Math.floor(age / 10) * 10` on Knex
- **THEN** it succeeds via a GROUP BY expression and the groups match the Array provider.

## ADDED Requirements

### Requirement: Parameterized cross-source pushdown
Knex SHALL advertise cross-source pushdown only for supported dialects and query shapes, bind transferred values as parameters, and respect statement, binding and payload limits.

#### Scenario: Scalar key lookup
- **WHEN** an eligible input supplies scalar keys within the destination limits
- **THEN** Knex can filter the destination with bound keys while preserving the original destination pipeline.

#### Scenario: Structured input
- **WHEN** a supported destination receives a small set of typed rows for a translatable composite or range match
- **THEN** Knex can join an inline bound relation and evaluate the match on the destination.

#### Scenario: Unsupported SQL shape
- **WHEN** a dialect cannot bind the required relation or preserve its input semantics
- **THEN** the strategy is unavailable and execution follows the bounded fallback.
