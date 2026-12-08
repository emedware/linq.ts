# write-only-queryable Specification

## Purpose

Provides a Queryable-compatible deferred write operation with a single execution lifecycle, explicit result modes, and runtime exclusion from read-source composition.

## Requirements

### Requirement: Common surface with write-only capabilities

WriteOnlyQueryable SHALL implement the public Queryable contract. Only predicate-less count(), toArray(), and then() SHALL trigger execution. Other query methods, including iteration, longCount, predicates passed to count, and composition methods, SHALL reject explicitly without executing the command. Regular Queryable implementations SHALL NOT be required to implement then or acquire write-result caching.

#### Scenario: Unsupported operation
- **WHEN** a caller invokes where, first, longCount, async iteration, or count(predicate) on a write-only queryable
- **THEN** it rejects as unsupported with no mutation.

### Requirement: Single execution per instance

A write-only queryable SHALL start at most one underlying command execution and share its pending promise across concurrent consumers. It SHALL retain successful results or failures. Further consumption SHALL reuse the outcome without retrying. Constructing another source SHALL represent another intentional execution.

#### Scenario: Concurrent consumers
- **WHEN** two count calls consume one increment command simultaneously
- **THEN** the underlying update runs once and both receive the same affected count.

#### Scenario: Retained failure
- **WHEN** a command fails and the same source is consumed again
- **THEN** it rejects with its retained failure without issuing another command.

### Requirement: Count and row result modes

The first supported terminal SHALL select count or rows execution mode. Rows mode SHALL cache affected snapshots and permit later count from their length. Count mode SHALL permit later count but reject toArray because row snapshots were not captured. The same rules SHALL apply while execution is pending. Unsupported returning modes SHALL reject before mutation.

#### Scenario: Rows then count
- **WHEN** toArray starts a command returning three affected rows and count follows
- **THEN** both share one rows execution and count returns three.

#### Scenario: Count then rows
- **WHEN** count starts a command and toArray follows
- **THEN** toArray rejects with a result-mode error and never executes another write or follow-up retrieval.

### Requirement: Awaitable write-only queryable

WriteOnlyQueryable SHALL implement PromiseLike<number> with then delegating to predicate-less count. Promise assimilation SHALL execute the command once and preserve success/failure behavior. Repeated await SHALL reuse the cached outcome. Ordinary queries SHALL remain non-thenable and await SHALL return their existing query object without execution.

#### Scenario: Await command
- **WHEN** a write-only queryable is awaited twice
- **THEN** both awaits produce the affected count and exactly one underlying execution occurs.

### Requirement: Read-source exclusion

Source-consuming query and CUD operations SHALL reject write-only queryables before evaluating them, even when they have cached rows. Guards SHALL cover base sources, joins, set operations, membership/comparison inputs, selectMany results, and source-driven writes across all providers. Explicitly materialized row arrays SHALL remain valid input data. Enforcement SHALL be run-time-only: no static type split SHALL distinguish write-only from readable sources.

#### Scenario: Completed write used as source
- **WHEN** a write source that completed toArray is supplied to from, join, or mergeFrom
- **THEN** it rejects without consuming the cached rows or executing another mutation.

#### Scenario: Explicit returned rows
- **WHEN** a caller supplies the array obtained by awaiting command.toArray as a source
- **THEN** ordinary queries can read those rows.

#### Scenario: Empty outer input
- **WHEN** a write source is supplied as a join/set input and another input is empty
- **THEN** validation still rejects before short-circuit evaluation can hide the invalid source.

### Requirement: Sync emit constructs sync write-only shape

Sync write emission SHALL construct a sync write-only queryable with sync dispatch and unchanged result-mode semantics, and SHALL NOT be thenable.

#### Scenario: Sync write result modes

- **WHEN** a sync `insert` command runs `count()` then `toArray()` (or the reverse)
- **THEN** `rows`-first shares one execution with later `count()` from length, while `count`-first rejects later `toArray()` with a result-mode error and never re-executes — identical to the existing sync semantics.

#### Scenario: No async write class in sync output

- **WHEN** a sync write template is compiled and bundled
- **THEN** the bundle references the sync emit helper and `SyncWriteOnlyQueryable` behavior, and the async `WriteOnlyQueryable` (promise `pending`/`joinPending`/`then`-to-count) is absent from the output.
