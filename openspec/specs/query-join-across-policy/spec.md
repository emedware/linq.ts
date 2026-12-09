# query-join-across-policy Specification

## Purpose

Layered policy and opt-in delivery for transparent cross-source joins: global defaults, per-store overrides, and per-join requests, with the join-across runner tree-shaken out until imported.

## Requirements

### Requirement: Layered join-across policy
The system SHALL resolve cross-source join policy from three layers in increasing precedence: global defaults, per-store policy, per-join request. Global defaults SHALL be transfer-off with finite budgets; the per-join request SHALL win over the store, which SHALL win over the global.

#### Scenario: Default denies transfer
- **WHEN** no policy is configured and a cross-context join executes
- **THEN** transfer-dependent strategies are unavailable and the join runs locally within default budgets.

#### Scenario: Store opts in, join opts out
- **WHEN** a store allows transfer but one join request forbids it
- **THEN** that join runs without transferring source-derived values to a remote destination.

### Requirement: Request-only sizes enforced by types
The system SHALL accept known and estimated input sizes and fan-out only on the per-join request. Global and store policy types SHALL NOT expose size fields, so a size supplied above the per-join layer is a compile-time error.

#### Scenario: Global size rejected
- **WHEN** a caller attempts to set a known input size on global or store policy
- **THEN** the type checker rejects it and the value has no effect.

### Requirement: Tree-shakeable resolver seam
The system SHALL ship `join()` with a minimal cross-context stub that throws a "no join-across configured" error naming the opt-in import. Importing the join-across entry SHALL patch the resolver seam with the real runner exactly once (re-import is a no-op), and the default bundle SHALL NOT contain the runner.

#### Scenario: Stub without import
- **WHEN** a cross-context join runs without the join-across entry imported
- **THEN** it throws before SQL execution and names the import that enables cross-source joins.

#### Scenario: Patch on import
- **WHEN** the join-across entry is imported and a cross-context join runs
- **THEN** the join executes via the patched runner and repeated imports do not change behavior.

