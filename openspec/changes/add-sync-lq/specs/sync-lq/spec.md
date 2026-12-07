# Spec Delta

## Purpose

Provides a synchronous LQ comprehension flavor over the generic Async parameter so sync-only consumers get the same query and CUD template syntax, reusing the exact parser, structural analysis, fragment inlining, and lambda building of the async path.

## ADDED Requirements

### Requirement: Sync LQ via generic Async parameter

The system SHALL parameterize `DesugarPlan`, `LqResult`, `buildWriteSource`, and `constructLqWrite` over `Async extends boolean`, so async templates behave exactly as today and sync templates desugar to the same method calls and dispatch through the sync CUD path with identical command semantics.

#### Scenario: Same template both flavors
- **WHEN** `update u in ${t} where u.id === 1 select { age: 2 }` runs via async `lq` and sync `lqSync` against equivalent targets
- **THEN** both patch the same rows and report equal affected counts (one promised, one plain).

#### Scenario: No duplicated lowering
- **WHEN** reviewing the sync LQ implementation
- **THEN** no forked parser, no forked `buildLq*` helpers, and no duplicated `desugar.ts` write path exists; `Async` selects only effects at the materialization/dispatch edge.

### Requirement: Sync source materialization

Sync write lowering SHALL materialize insertion/merge sources synchronously via `SyncQuerySource.toArray()` or iterable spread, rejecting async `QuerySource` inputs before mutation with the same diagnostics as async.

#### Scenario: Async source in sync template
- **WHEN** a sync source-driven insert receives an async `QuerySource`
- **THEN** it throws before changing the target.

### Requirement: Sync LQ entry and compiled emission

The system SHALL expose a sync LQ entry (e.g. `lqSync` tag plus `constructLqWriteSync`) with the same grammar, clause-index diagnostics, placeholder capture, and compiled-emission parity as async.

#### Scenario: Compiled sync write
- **WHEN** the build plugin emits a sync write call
- **THEN** placeholder expressions evaluate once and execution parity with the runtime tag holds.
