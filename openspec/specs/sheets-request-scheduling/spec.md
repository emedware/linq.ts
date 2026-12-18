# sheets-request-scheduling Specification

## Purpose

Schedules participating Sheets requests within configured quotas while preserving operation semantics, promise lifecycles, and safe recovery across browser and server runtimes.

## Requirements

### Requirement: Quota-scoped admission
Scheduling SHALL enforce configurable independent read and write budgets for participating requests, keyed by Google project and effective quota principal. Dispatch SHALL also respect configured concurrency and queue bounds. Missing global visibility SHALL be documented, and scheduler keys SHALL exclude credential material.

Each coordinated operation SHALL account for actual reads and writes against independent reservations owned by that operation.

#### Scenario: Shared service account
- **WHEN** several app users make requests through one service account
- **THEN** they share its principal budget rather than receiving separate per-POV allowances.

#### Scenario: Read budget exhausted
- **WHEN** queued reads have exhausted their configured allowance while write capacity remains
- **THEN** read dispatch waits and independent writes remain eligible.

#### Scenario: Concurrent mixed-quota operations
- **WHEN** a push needs a read with no read capacity, or another invocation exits while the push holds its reservation
- **THEN** the push defers before business mutation if capacity is unavailable, and the other invocation cannot alter its reservation.

### Requirement: Promise completion and bounded waiting

Queued and retrying calls SHALL retain pending promises until their own result, cancellation, deadline, or terminal failure. Queue overflow SHALL reject before dispatch. Cancellation before dispatch SHALL remove the call without remote effects. Cancellation after dispatch SHALL preserve uncertain write outcomes.

#### Scenario: Delayed success
- **WHEN** quota capacity becomes available before the deadline
- **THEN** the original promise resolves with the operation result after dispatch.

#### Scenario: Abort queued call
- **WHEN** a caller cancels while queued
- **THEN** its promise rejects and the operation is not sent.

#### Scenario: Abort dispatched write
- **WHEN** a caller cancels after a write may have committed
- **THEN** the outcome remains uncertain and durable recovery information is retained.

### Requirement: One bounded retry owner
Each actual network attempt SHALL have one scheduler retry owner. Safe retries SHALL use capped exponential backoff with jitter, respect valid server retry-delay hints, and obey an overall deadline and attempt limit. Every dispatched retry SHALL consume budget. Authentication and permanent validation failures SHALL terminate.

#### Scenario: Nested read layers
- **WHEN** a scheduled read passes through provider and transport wrappers and receives quota errors
- **THEN** only the configured owner retries and total attempts stay within one limit.

#### Scenario: Server delay
- **WHEN** a response supplies a valid retry delay longer than the remaining deadline
- **THEN** the call terminates immediately with a deadline-exhausted outcome and dispatches no further attempt.

### Requirement: Outcome-aware write retry

Writes SHALL be automatically retried only when no mutation is established or negotiated durable replay protects the unchanged operation. Possible partial or committed effects SHALL require receipt recovery or explicit reconciliation. Replay SHALL preserve exact payload, request identity, scope, and reference cursor.

#### Scenario: Lost append response
- **WHEN** a write response is lost after dispatch
- **THEN** an unprotected append is not blindly repeated.

#### Scenario: Safe durable replay
- **WHEN** a receipt-capable endpoint receives a retry after an uncertain result
- **THEN** the same frozen request is used and remote effects are not duplicated.

### Requirement: Semantics-preserving native batching

Scheduling SHALL count a native Sheets batch as one read or write request and batch only compatible work. Batching SHALL preserve authorization, result mapping, freshness boundaries, operation ordering, formula protections, and atomic submission boundaries. Independent mutation submissions SHALL not be merged.

#### Scenario: Combined reads
- **WHEN** compatible range reads share a native request
- **THEN** each caller receives its own correctly decoded result and one read admission is charged.

#### Scenario: Independent pushes
- **WHEN** two callers submit separate atomic batches
- **THEN** their mutation and receipt boundaries remain independent.

### Requirement: Lock-safe server deferral

Coordinated execution SHALL obtain quota admission before its business critical section. Quota waits or backoff SHALL not hold that critical section open. Deferral after preflight SHALL discard stale plans and revalidate on re-entry. Possible mutation SHALL retain indeterminate semantics.

#### Scenario: Quota unavailable
- **WHEN** a coordinated operation lacks capacity before its first mutation
- **THEN** the endpoint defers without holding a business lock or changing business data.

#### Scenario: Restart after deferred preflight
- **WHEN** another writer changes rows before the deferred attempt returns
- **THEN** the attempt rereads and replans under ownership before writing.

### Requirement: Shared authority and synchronous runtimes

Server scheduling SHALL support a shared admission store across invocations and report its coordination scope. Synchronous Apps Script handlers SHALL return bounded deferral hints when waiting would exceed their budget. Client promises SHALL handle such deferrals without renewing deadlines indefinitely.

#### Scenario: Apps Script overload
- **WHEN** a synchronous handler cannot obtain admission within its execution budget
- **THEN** it returns a structured quota deferral and retry delay without sleeping through the quota window.

#### Scenario: Multiple invocations
- **WHEN** two endpoint invocations compete for shared admission
- **THEN** their reservations are serialized and cannot both consume the same available allowance.

### Requirement: Diagnostics and independent imports

The scheduler SHALL expose queued, retrying, dispatched, and settled diagnostics without secrets. Its browser entry SHALL remain independent of remote LINQ implementations, server handlers, and database drivers. Injected clock, timer, and randomness seams SHALL allow deterministic verification.

#### Scenario: Transport-only import
- **WHEN** a browser imports the scheduler and Sheets push/pull client
- **THEN** the graph excludes direct-provider and server implementations.

#### Scenario: Quota wait visible
- **WHEN** a request waits for budget
- **THEN** status reports its wait reason and next eligible time without leaking tokens.
