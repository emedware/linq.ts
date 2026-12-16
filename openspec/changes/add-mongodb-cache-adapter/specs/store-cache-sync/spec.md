# Spec Delta

## ADDED Requirements

### Requirement: Transport capability advertisement

`describe()` results SHALL optionally advertise pull support, push support, incremental-pull support, and pagination support. Existing adapters that omit these fields SHALL be interpreted as fully capable, preserving current Knex behavior without changes.

#### Scenario: Legacy describe stays valid
- **WHEN** an existing Knex adapter describes a store without capability fields
- **THEN** clients treat pull and push as supported exactly as before

#### Scenario: Push-unsupported describe is honored
- **WHEN** a capability-limited adapter describes a store with push unsupported
- **THEN** clients surface the limitation before attempting a push, and no push is issued implicitly by auto-sync
