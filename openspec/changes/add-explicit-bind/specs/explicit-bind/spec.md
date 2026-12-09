# explicit-bind Specification

## Purpose (change context — not archived)

Explicit closure-value bindings for remotely compiled lambdas: one emitted shape that runs identically on closure-executing roots (mem/sync) and source-parsing roots (knex/IDB/sheets).

## ADDED Requirements

### Requirement: Bind carries names, not values-by-position

The system SHALL expose a `bind` operator mapping binding names to snapshotted values: `from(entries).bind({ k })`. Keys are binding names (identifier-shaped, no `__`-sentinel prefix, no collision with a visible range/`let` name); values are snapshotted at the call. Hand-written chains may use any object form (shorthand `{ k }` or aliasing `{ v: k }`) — both bind identically, since the runtime object carries no spelling of how it was written. Only the `lq` compiler is constrained: it emits shorthand (`.bind({ k })`) or global synthetics (`.bind({ __vN })`), never computed keys or spreads, so emitted code stays greppable and collision-free.

#### Scenario: Shorthand and alias bind identically
- **WHEN** calling `.bind({ k })` or `.bind({ v: k })` where `k` is in scope
- **THEN** the query carries the snapshot forward under the written key (`k` or `v`); a `__`-prefixed or colliding key throws naming the rule.

### Requirement: Early binding with snapshot semantics

Bindings SHALL be snapshotted at the `bind` call and frozen for the rest of the chain. A `bind` MUST precede its first use; parsing a free identifier with no active binding throws the free-identifier diagnostic with a "did you forget `.bind` before this operator?" hint. Mutating the outer variable after `bind` does not change query results on any provider.

#### Scenario: Bind-before-use with frozen value
- **WHEN** running `let k = 1; const q = from(x).bind({ k }); k = 2; await q.where((e) => e.stuff > k).toArray()`
- **THEN** rows reflect `k = 1` on mem, sync, and knex alike.

### Requirement: Parsers resolve bound identifiers to parameters

Every lambda parser (`parsePredicate`, `parseValue`, `parseScalarLambda`, `parseObject`, join/group variants) SHALL accept a bindings scope; a bound identifier lowers to a bound parameter (`?`) exactly like an inlined literal. Lambda params shadow bind keys; a bind key colliding with a reserved sentinel (`__outer`, `__key`, `__items`, `__vN`) or a visible range/`let` name fails loudly.

#### Scenario: Same code on mem and knex
- **WHEN** running `from(entries).bind({ k }).where((e) => e.stuff > k)` on mem and knex roots
- **THEN** both return identical rows; knex emits `WHERE stuff > ?` with `k` as the binding.

### Requirement: Scalar-only binding values

Binding values SHALL be scalars (`number | string | boolean | null | undefined`). Objects, arrays, Dates, functions SHALL fail at `bind` with a diagnostic naming the scalar rule. Computed-member binds (`e[k]`) SHALL fail at parse: `?` is a value slot, never an identifier slot.

#### Scenario: Non-scalar rejects
- **WHEN** calling `.bind({ k })` where `k` is an object or array
- **THEN** `bind` throws before any operator parses.
