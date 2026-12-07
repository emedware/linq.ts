# Spec Delta

## MODIFIED Requirements

### Requirement: Common surface with write-only capabilities

WriteOnlyQuerySource SHALL implement the public QuerySource contract. Only predicate-less count(), toArray(), and then() SHALL trigger execution. Other query methods, including iteration, longCount, predicates passed to count, and composition methods, SHALL reject explicitly without executing the command. Regular QuerySource implementations SHALL NOT be required to implement then or acquire write-result caching.

#### Scenario: Unsupported operation
- **WHEN** a caller invokes where, first, longCount, async iteration, or count(predicate) on a write-only source
- **THEN** it rejects as unsupported with no mutation.

### Requirement: Read-source exclusion

Source-consuming query and CUD operations SHALL reject write-only sources before evaluating them, even when they have cached rows. Guards SHALL cover base sources, joins, set operations, membership/comparison inputs, selectMany results, and source-driven writes across all providers. Explicitly materialized row arrays SHALL remain valid input data. Enforcement SHALL be run-time-only: no static type split SHALL distinguish write-only from readable sources.

#### Scenario: Completed write used as source
- **WHEN** a write source that completed toArray is supplied to from, join, or mergeFrom
- **THEN** it rejects without consuming the cached rows or executing another mutation.

#### Scenario: Explicit returned rows
- **WHEN** a caller supplies the array obtained by awaiting command.toArray as a source
- **THEN** ordinary queries can read those rows.

#### Scenario: Empty outer input
- **WHEN** a write source is supplied as a join/set input and another input is empty
- **THEN** validation still rejects before short-circuit evaluation can hide the invalid source.
