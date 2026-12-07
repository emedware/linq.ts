# Spec Delta

## Purpose

Provides synchronous staged transactions over the generic Async parameter so sync-only consumers can scope sync CUD writes atomically, reusing the exact staging, aliasing, settlement, and scoped-read guard logic of the async path.

## ADDED Requirements

### Requirement: Sync transactions via generic Async parameter

The system SHALL parameterize `Transaction`, `beginTransaction`/`beginScopedTransaction`, `commit`/`rollback`, `query`, `guardScopedQuery`, and `AStore.transaction` over `Async extends boolean`, so `Async=true` preserves promise behavior and `Async=false` stages, commits, and rolls back synchronously with identical visibility and settlement semantics.

#### Scenario: Same staging both flavors
- **WHEN** a sync and an async transaction each insert then roll back
- **THEN** both live collections retain prior contents and both staged views observed the insert before rollback.

#### Scenario: No duplicated staging
- **WHEN** reviewing the sync transaction implementation
- **THEN** no copy of the staged-copy map, `stagingFor` aliasing, `txEntries` validation, settlement flags, or scoped guards exists; sync is a generic instantiation.

### Requirement: Sync store transaction helper

The sync store SHALL expose a sync `transaction(targets, callback)` accepting sync callbacks, validating named tables, binding each to one scoped sync transaction, committing on success and rolling back on throw with the same error semantics as async.

#### Scenario: Sync callback failure
- **WHEN** a sync callback writes two targets then throws
- **THEN** rollback discards both writes and the call rethrows the original error.

### Requirement: Sync scoped reads

Sync `query(target)` and derived sync views SHALL observe staged writes, share staged state across aliases, and reject execution after settlement, including sync iteration already in progress.

#### Scenario: Escaped sync query
- **WHEN** a staged sync query is retained and materialized after commit
- **THEN** execution throws even though the live rows remain accessible.
