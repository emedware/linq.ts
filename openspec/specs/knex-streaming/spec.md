# knex-streaming Specification

## Purpose

Row-by-row remote consumption so large result sets never buffer and early exit cancels the cursor.

## Requirements

### Requirement: Async iteration with cursor cancel
The system SHALL implement `Symbol.asyncIterator` on `KnexQueryable` streaming rows via the driver cursor; breaking out of `for await` destroys the cursor without fetching the remainder.

#### Scenario: Early break fetches one batch
- **WHEN** iterating `orderBy(age).stream()` and breaking after 2 rows of 10k
- **THEN** only the fetched batches hit the driver and the cursor is closed (no full `toArray` in `executedQueries`).

### Requirement: Probe terminals without full buffering
The system SHALL implement `first/single/last/any` as bounded probes (`LIMIT 1/2`, `EXISTS`) that never materialize the full set.

#### Scenario: Single probe bound
- **WHEN** running `where(dept === 'HR').single()` over 10k HR rows
- **THEN** the driver returns at most 2 rows and the terminal throws cardinality violation.
