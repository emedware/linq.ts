## MODIFIED Requirements

### Requirement: Durable execution integration
Coordinated writes SHALL preserve the submitted identities and payloads and follow the durable-client-batches recovery contract.

Receipt lookup and replay SHALL verify request identity, payload fingerprint and authenticated scope before acknowledging a result. An expired or unverifiable receipt SHALL require explicit reconciliation.

#### Scenario: Interrupted durable operation
- **WHEN** a browser closes after an operation may have committed but before local acknowledgement
- **THEN** recovery follows [durable-client-batches](../../../add-durable-client-batches/specs/durable-client-batches/spec.md), preserves later edits, and avoids blind duplicate execution.

#### Scenario: Receipt identity mismatch
- **WHEN** a receipt shares the submitted request ID but belongs to different payload bytes or scope
- **THEN** recovery neither acknowledges the receipt nor re-executes the submission.
