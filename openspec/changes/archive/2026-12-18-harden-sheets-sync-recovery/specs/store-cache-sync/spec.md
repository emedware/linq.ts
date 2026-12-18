## MODIFIED Requirements

### Requirement: Expired replay horizon
Endpoints SHALL distinguish an expired replay reference from an unseen valid request. An accepted historical result SHALL retain its original cursor and mappings. Clients SHALL reconcile that result before refreshing later changes. Receipt expiry or invalid schema/authorization scope SHALL require explicit recovery rather than re-execution.

Reclaiming the last evidence needed to reject a replay SHALL atomically invalidate its replay eligibility, independently of cursor retention.

#### Scenario: Receipt already reclaimed
- **WHEN** an uncertain request is retried outside its supported replay horizon
- **THEN** the endpoint rejects replay and the client retains reconciliation information instead of treating it as a new request.

#### Scenario: Idle store receipt cleanup
- **WHEN** maintenance reclaims expired receipts while the cursor boundary stays unchanged
- **THEN** recovering a committed generated-key insertion requires reconciliation and creates no second row.
