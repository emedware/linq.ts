# Knex provider delta

## MODIFIED Requirements

### Requirement: Translation pipeline with parameterized SQL

The system SHALL parse lambdas to `DbValue` trees and lower them via `toKnexWhere/toKnexSelect/toKnexOrderChain/toKnexJoin/toKnexGroupBy`, emitting `??` identifiers and `?` value bindings, never interpolated values.

#### Scenario: Filtered sum leaves no object placeholder

- **WHEN** running `from('users').where(u => u.department === 'HR').sum(u => u.salary)`
- **THEN** the SQL contains no `[object Object]` and the result equals the Array provider.

## ADDED Requirements

### Requirement: Pushdown behind the join-across entry

Knex SHALL expose bound scalar-membership fetches and inline-relation capability probes only when the join-across entry is imported. The default provider bundle SHALL contain no pushdown machinery; same-context native joins are unaffected.

#### Scenario: Default bundle has no pushdown

- **WHEN** the join-across entry is not imported
- **THEN** the Knex queryable exposes no cross-source fetch hooks and cross-context joins throw the stub error.

#### Scenario: Pushdown active after import

- **WHEN** the join-across entry is imported and a small transfer side fits policy
- **THEN** the destination fetches matching candidates with bound keys within dialect binding limits.
