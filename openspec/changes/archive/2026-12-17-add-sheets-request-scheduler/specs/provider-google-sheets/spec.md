# Spec Delta

## ADDED Requirements

### Requirement: Scheduled transport requests

The built-in fetch transport SHALL support shared request scheduling for discovery, reads, metadata operations, and writes. A scheduled request SHALL have one retry owner across provider and transport layers. Custom injected transports SHALL be supported through explicit scheduling wrappers and retain documented ownership behavior.

#### Scenario: Discovery and grid reads share admission
- **WHEN** several provider instances use the same configured scheduler and quota scope
- **THEN** their actual discovery and grid-read attempts share the same read budget.

#### Scenario: Provider uses scheduled fetch transport
- **WHEN** both the provider and its fetch transport encounter a quota error on one logical read
- **THEN** retry attempts follow one scheduler policy without multiplication across layers.

#### Scenario: Write waits for capacity
- **WHEN** a definite unsent write is queued because its write budget is exhausted
- **THEN** its promise remains pending until capacity, cancellation, deadline, or a terminal failure.
