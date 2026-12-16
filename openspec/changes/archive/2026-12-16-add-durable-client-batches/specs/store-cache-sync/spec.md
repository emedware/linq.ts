# Spec Delta

## ADDED Requirements

### Requirement: Negotiated batch replay

Transports SHALL advertise optional stable-request replay support and retention limits. Requests using that capability SHALL carry a stable batch request ID. Endpoints without it SHALL preserve existing protocol behavior, while durable executors SHALL treat uncertain unsupported outcomes as reconciliation-required.

#### Scenario: Legacy endpoint
- **WHEN** describe omits replay support
- **THEN** existing manual synchronization remains compatible and durable recovery does not assume duplicate suppression.

### Requirement: Atomic request receipt

Replay-capable endpoints SHALL bind request IDs to authenticated namespace, endpoint/store scope, payload fingerprint, and an original terminal result. Accepted business mutations and their receipt SHALL commit atomically. Concurrent identical requests SHALL converge on one result. Incompatible reuse SHALL reject without mutation.

#### Scenario: Duplicate accepted request
- **WHEN** a request is retried after commit and before receipt expiry
- **THEN** the endpoint returns its original terminal result and applies no additional business effects.

#### Scenario: Same ID different request
- **WHEN** an existing request ID is sent with a different payload
- **THEN** the endpoint rejects incompatible reuse before mutation.

#### Scenario: Refused request retried
- **WHEN** an endpoint records a terminal conflict refusal and receives the same request again
- **THEN** it returns that refusal and a revised submission requires a new request ID.

### Requirement: Expired replay horizon

Endpoints SHALL distinguish an expired replay reference from an unseen valid request. An accepted historical result SHALL retain its original cursor and mappings. Clients SHALL reconcile that result before refreshing later changes. Receipt expiry or invalid schema/authorization scope SHALL require explicit recovery rather than re-execution.

#### Scenario: Receipt already reclaimed
- **WHEN** an uncertain request is retried outside its supported replay horizon
- **THEN** the endpoint rejects replay and the client retains reconciliation information instead of treating it as a new request.
