# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: Collection snapshot isolation

Collection bindings SHALL retain array or Set receiver semantics and snapshot contents at bind time. Mutating the original collection or rebinding a descendant chain MUST NOT change previously composed queries on memory, sync, Knex, IndexedDB, or Sheets roots.

#### Scenario: Mutation after binding
- **WHEN** binding an array or Set containing `1`, then adding `2` to the original before composing or executing membership
- **THEN** the query observes only the original collection contents.

#### Scenario: Rebinding a branch
- **WHEN** a descendant rebinds `ids` while another query retains the earlier binding
- **THEN** each query uses its own snapshot.
