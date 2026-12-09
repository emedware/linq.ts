# provider-knex Specification

## Purpose

How LINQ queries become parameterized SQL on Knex, including known dialect boundaries.

## Requirements

### Requirement: Translation pipeline with parameterized SQL
The system SHALL parse lambdas to `DbValue` trees and lower them via `toKnexWhere/toKnexSelect/toKnexOrderChain/toKnexJoin/toKnexGroupBy`, emitting `??` identifiers and `?` value bindings, never interpolated values.

#### Scenario: Filtered sum leaves no object placeholder
- **WHEN** running `from('users').where(u => u.department === 'HR').sum(u => u.salary)`
- **THEN** the SQL contains no `[object Object]` and the result equals the Array provider.

### Requirement: Boolean marker round-trip
The system SHALL encode projected booleans as `CASE WHEN <cond> THEN <true-marker> ELSE <false-marker> END` with PUA markers and decode them in post-processing, since SQL has no portable boolean literal.

#### Scenario: Boolean projection
- **WHEN** selecting `(u) => ({ flag: u.age >= 18 })`
- **THEN** sqlite rows decode to `true/false` booleans matching the Array provider.

### Requirement: Corrected limitations and dialect support
The system SHALL support expression group keys, with SQLite as the primary dialect and PostgreSQL, MySQL, MSSQL and Oracle on a best-effort basis. Filtered and ordered inners in a shared execution context SHALL follow the composable subquery requirements. Direct joins with in-memory rows and unsupported expressions such as deeply nested key-derived expressions SHALL produce explicit errors.

#### Scenario: Stale limitation retired
- **WHEN** grouping by `Math.floor(age / 10) * 10` on Knex
- **THEN** it succeeds via a GROUP BY expression and the groups match the Array provider.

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

### Requirement: Pushdown behind the join-across entry
Knex SHALL expose bound scalar-membership fetches and inline-relation capability probes only when the join-across entry is imported. The default provider bundle SHALL contain no pushdown machinery; same-context native joins are unaffected.

#### Scenario: Default bundle has no pushdown
- **WHEN** the join-across entry is not imported
- **THEN** the Knex queryable exposes no cross-source fetch hooks and cross-context joins throw the stub error.

#### Scenario: Pushdown active after import
- **WHEN** the join-across entry is imported and a small transfer side fits policy
- **THEN** the destination fetches matching candidates with bound keys within dialect binding limits.
