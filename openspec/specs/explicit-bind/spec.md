# explicit-bind Specification

## Purpose

Explicit closure-value bindings for remotely compiled lambdas: one emitted shape that runs identically on closure-executing roots (mem/sync) and source-parsing roots (knex/IDB/sheets).

## Requirements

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

Binding values SHALL accept existing scalars (`number | string | boolean | null | undefined`) and arrays or Sets containing finite numbers, strings, booleans, or null. Collection elements MUST share one non-null scalar type. Other objects, Dates, functions, nested collections, sparse arrays, undefined elements, and non-finite numbers in collections SHALL fail at bind with a diagnostic naming the binding and invalid value. Computed-member binds (`e[k]`) SHALL still fail at parse.

#### Scenario: Non-scalar rejects
- **WHEN** calling `.bind({ k })` where `k` is an ordinary object or an array containing an object
- **THEN** bind throws before any operator parses with a diagnostic naming `k` and the supported values.

#### Scenario: Supported collections bind
- **WHEN** binding `[1, 2, null]`, an empty array, or a Set of strings
- **THEN** bind accepts and snapshots the collection without changing scalar binding behavior.

#### Scenario: Invalid collection elements reject
- **WHEN** binding `[1, '1']`, `[undefined]`, `[NaN]`, `[Infinity]`, a sparse array, or a nested collection
- **THEN** bind rejects before query execution and identifies the invalid binding.

### Requirement: Collection snapshot isolation

Collection bindings SHALL retain array or Set receiver semantics and snapshot contents at bind time. Mutating the original collection or rebinding a descendant chain MUST NOT change previously composed queries on memory, sync, Knex, IndexedDB, or Sheets roots.

#### Scenario: Mutation after binding
- **WHEN** binding an array or Set containing `1`, then adding `2` to the original before composing or executing membership
- **THEN** the query observes only the original collection contents.

#### Scenario: Rebinding a branch
- **WHEN** a descendant rebinds `ids` while another query retains the earlier binding
- **THEN** each query uses its own snapshot.
