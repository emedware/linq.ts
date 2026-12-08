# Spec Delta

## ADDED Requirements

### Requirement: Sync emit constructs sync write-only shape

Sync write emission SHALL construct a sync write-only queryable with sync dispatch and unchanged result-mode semantics, and SHALL NOT be thenable.

#### Scenario: Sync write result modes

- **WHEN** a sync `insert` command runs `count()` then `toArray()` (or the reverse)
- **THEN** `rows`-first shares one execution with later `count()` from length, while `count`-first rejects later `toArray()` with a result-mode error and never re-executes — identical to the existing sync semantics.

#### Scenario: No async write class in sync output

- **WHEN** a sync write template is compiled and bundled
- **THEN** the bundle references the sync emit helper and `SyncWriteOnlyQueryable` behavior, and the async `WriteOnlyQueryable` (promise `pending`/`joinPending`/`then`-to-count) is absent from the output.
