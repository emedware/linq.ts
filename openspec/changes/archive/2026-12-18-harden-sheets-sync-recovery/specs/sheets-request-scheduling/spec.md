## MODIFIED Requirements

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

### Requirement: One bounded retry owner
Each actual network attempt SHALL have one scheduler retry owner. Safe retries SHALL use capped exponential backoff with jitter, respect valid server retry-delay hints, and obey an overall deadline and attempt limit. Every dispatched retry SHALL consume budget. Authentication and permanent validation failures SHALL terminate.

#### Scenario: Nested read layers
- **WHEN** a scheduled read passes through provider and transport wrappers and receives quota errors
- **THEN** only the configured owner retries and total attempts stay within one limit.

#### Scenario: Server delay
- **WHEN** a response supplies a valid retry delay longer than the remaining deadline
- **THEN** the call terminates immediately with a deadline-exhausted outcome and dispatches no further attempt.
