# expression-language Specification (delta)

## Purpose (change context — not archived)

Extend parse entry points with an explicit bindings scope for the `explicit-bind` capability.

## ADDED Requirements

### Requirement: Parse entry points accept a bindings scope

The system SHALL extend `parsePredicate`, `parseObject`, `parseValue`, `parseJoinResult`, `parseGroupResult` (and scalar/join/group variants) with an explicit bindings scope mapping names to scalar values. A bare identifier matching a bound name lowers to a bound parameter; unmatched bare identifiers keep throwing the unsupported-free-identifier error.

#### Scenario: Bound identifier compiles, unbound still rejects
- **WHEN** parsing `where(u => u.age > k)` with scope `{ k: 5 }`
- **THEN** the IR is `age > DbAtom(5)`; without the scope it throws as today.
