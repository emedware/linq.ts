# Spec Delta

## MODIFIED Requirements

### Requirement: Named target callback

A capable store SHALL expose `transaction(targets, callback)` directly, accepting a record of tables and passing a corresponding record of transaction-bound roots to the callback. Keys and entry types SHALL be preserved. Each bound root SHALL expose direct writes and transaction-scoped queries. The callback SHALL receive only the named roots.

#### Scenario: Two named targets
- **WHEN** a caller supplies `{ users, audit }`
- **THEN** the callback receives typed `users` and `audit` roots whose reads and writes share one transaction.

### Requirement: Scope validation and capability

The transaction method SHALL be exposed on every `AStore` store supporting declared-target scoped transactions; no composed-view probe SHALL gate it. All supplied targets SHALL be validated as store-created tables owned by the store before invoking the callback. Transaction-bound roots SHALL reject as targets (no nesting), as SHALL foreign or derived roots. Invalid targets SHALL reject without mutations or callback execution. Existing manual transaction APIs SHALL remain supported.

#### Scenario: Foreign target
- **WHEN** the target record includes a root from another store
- **THEN** the call rejects before callback execution and any opened transaction is cleaned up.

#### Scenario: Unsupported executor
- **WHEN** a store lacks the scoped transaction capability
- **THEN** its `transaction` rejects (or is absent) with an explicit error rather than exposing a view without it.
