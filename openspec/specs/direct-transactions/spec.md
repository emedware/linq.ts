# direct-transactions Specification

## Purpose

Provides atomic direct CRUD operations over named query roots with automatic transaction settlement and transaction-scoped reads.

## Requirements

### Requirement: Named target callback

A capable store SHALL expose `transaction(targets, callback)` directly, accepting a record of tables and passing a corresponding record of transaction-bound roots to the callback. Keys and entry types SHALL be preserved. Each bound root SHALL expose direct writes and transaction-scoped queries. The callback SHALL receive only the named roots.

#### Scenario: Two named targets
- **WHEN** a caller supplies `{ users, audit }`
- **THEN** the callback receives typed `users` and `audit` roots whose reads and writes share one transaction.

### Requirement: Automatic settlement

The transaction call SHALL await a synchronous or asynchronous callback result, commit on success, and resolve that result only after successful commit. A callback throw or rejection SHALL trigger rollback and reject with the original error when rollback succeeds. Commit failure SHALL reject. A rollback failure SHALL preserve both the callback error and rollback error in an AggregateError in that order.

#### Scenario: Successful callback
- **WHEN** the callback writes both targets and returns a value
- **THEN** both writes are committed and the call resolves that value after commit.

#### Scenario: Callback failure
- **WHEN** the callback throws after writing both targets
- **THEN** rollback discards those writes and the call rejects with the thrown error.

#### Scenario: Settlement failure
- **WHEN** commit fails or rollback fails
- **THEN** the call rejects, exposing the commit error or both callback and rollback errors respectively.

### Requirement: Scope validation and capability

The transaction method SHALL be exposed on every `AStore` store supporting declared-target scoped transactions; no composed-view probe SHALL gate it. All supplied targets SHALL be validated as store-created tables owned by the store before invoking the callback. Transaction-bound roots SHALL reject as targets (no nesting), as SHALL foreign or derived roots. Invalid targets SHALL reject without mutations or callback execution. Existing manual transaction APIs SHALL remain supported.

#### Scenario: Foreign target
- **WHEN** the target record includes a root from another store
- **THEN** the call rejects before callback execution and any opened transaction is cleaned up.

#### Scenario: Unsupported executor
- **WHEN** a store lacks the scoped transaction capability
- **THEN** its `transaction` rejects (or is absent) with an explicit error rather than exposing a view without it.

### Requirement: Bound root lifetime and source scope

Bound roots and their derived queries SHALL reject execution after transaction settlement. Within the callback, bound sources used for supported source-driven writes SHALL observe prior writes in that transaction. Derived queries SHALL retain ordinary read-only query behavior.

#### Scenario: Escaped query
- **WHEN** a derived query is retained and executed after callback completion
- **THEN** execution rejects even if the underlying memory rows remain accessible.

#### Scenario: Merge reads prior writes
- **WHEN** a supported merge reads a bound source after an earlier callback write
- **THEN** the merge observes that write in the same transaction.
