## MODIFIED Requirements

### Requirement: Unknown remote outcomes
After ambiguous dispatch, the executor SHALL preserve the journal across restarts. Recovery SHALL query a supported outcome API or use negotiated safe replay of the unchanged request. Temporary lookup failure SHALL retain lookup eligibility without granting replay permission. If both recovery paths are unavailable, or recovery has terminally expired, the executor SHALL require explicit reconciliation.

#### Scenario: Lost acknowledgement
- **WHEN** the server committed but the browser closed before storing its response
- **THEN** recovery obtains the original result without duplicating effects when replay is supported.

#### Scenario: Unsupported recovery
- **WHEN** the outcome is uncertain and the endpoint offers neither safe replay nor outcome lookup
- **THEN** the executor preserves the journal and exposes reconciliation-required without automatic resend.

#### Scenario: Outcome-only recovery
- **WHEN** dispatch loses its response and the outcome service is temporarily unavailable
- **THEN** a later recovery can acknowledge a verified result without resending the operation.
