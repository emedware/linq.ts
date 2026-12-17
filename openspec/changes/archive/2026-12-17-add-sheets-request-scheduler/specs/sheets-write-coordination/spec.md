# Spec Delta

## ADDED Requirements

### Requirement: Quota admission and deferred execution

The coordinator SHALL integrate scheduler admission before its business critical section and SHALL release ownership before quota waits or backoff. Synchronous handlers SHALL return structured quota deferral with a retry delay. Definite deferral SHALL remain distinct from lock contention and indeterminate mutation.

#### Scenario: Deferred synchronous request
- **WHEN** Apps Script cannot obtain quota capacity within its admission budget
- **THEN** it returns quota deferral before business mutation, releases all ownership, and leaves no client-held write authority.

#### Scenario: Quota exhausted during preflight
- **WHEN** a definite read-only preflight step encounters a quota response while the operation owns the write lock
- **THEN** the coordinator exits the critical section before waiting and subsequent attempts repeat fresh validation.

#### Scenario: Failure after possible mutation
- **WHEN** a quota-like or network error occurs after an earlier mutation might have succeeded
- **THEN** the response preserves an indeterminate outcome and receipt/reconciliation recovery rather than classifying the whole operation as definitely uncommitted.
