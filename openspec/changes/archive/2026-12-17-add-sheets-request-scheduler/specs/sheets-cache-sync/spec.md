# Spec Delta

## ADDED Requirements

### Requirement: Scheduled synchronization and replay

Sheets cache clients and server handlers SHALL integrate quota scheduling while preserving whole-batch acceptance, durable request identity, and immutable payloads. Deferrals SHALL not advance the acknowledged cache cursor or clear pending edits. Receipt lookup and recovery requests SHALL consume their actual read/write budgets.

#### Scenario: Quota-deferred push
- **WHEN** a definite pre-mutation push is deferred for quota capacity
- **THEN** its durable batch ID and payload remain unchanged and pending edits and acknowledged cursor remain intact.

#### Scenario: Recovery traffic
- **WHEN** a push outcome is uncertain and durable recovery queries its receipt or replays it safely
- **THEN** recovery requests pass through scheduler admission and remain bounded by the original execution deadline or a separately explicit recovery attempt.

#### Scenario: Pull requires several scans
- **WHEN** a pull scans native tables and companion state through several API calls
- **THEN** scheduling accounts for those actual requests rather than charging the whole pull as one Google read.
