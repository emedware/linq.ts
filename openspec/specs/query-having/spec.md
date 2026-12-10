# query-having Specification

## Purpose

Post-group row filtering with HAVING semantics: filter grouped rows by key or
aggregate after the grouping is computed, in the same single statement (SQL)
or pass (memory) as the group itself.

## Requirements

### Requirement: Having filters grouped rows on every provider

The system SHALL provide a post-group filter stage over grouped rows that
keeps only groups matching a predicate on the group key and its aggregates,
lowered natively per provider (memory: filter over grouped rows; SQL:
`HAVING` in the same statement as the `GROUP BY`).

#### Scenario: Memory filters groups by aggregate
- **WHEN** grouping users by department and filtering groups with more than one member
- **THEN** only groups satisfying the predicate are returned, with byte-identical rows across executions.

#### Scenario: Knex emits HAVING in one statement
- **WHEN** grouping a table and filtering groups by an aggregate
- **THEN** the composed query emits a single statement with `HAVING`, no extra round trip, and rows match the memory provider for the same fixture.
