# Proposal

## Why

Sequence operators currently disappear after ordinary async memory query chaining, and writable memory roots expose async signatures while returning sync pipelines for several operators. The sync/async distinction should determine terminal execution and result flavor; provider capabilities should determine whether an operator is supported.

## What Changes

- Expose `reverse`, `append`, `prepend`, `skipWhile`, `takeWhile`, `skipLast`, `takeLast`, `chunk`, `zip`, and `selectMany` consistently on sync and async query surfaces, preserving query flavor through every operator.
- Complete async memory implementations using the existing sync pipeline and route writable memory reads through the matching async adapter.
- Give remote providers explicit unsupported-operation diagnostics for newly exposed operators, preserving existing native support such as ordered reversal and avoiding implicit client materialization.
- Describe these as sequence operations over iteration order, including Set insertion order; retain current memory plugin ownership and synchronous secondary-input contracts.
- **BREAKING**: Fix memory-root extras that currently return sync objects despite async declarations; async callers receive actual async terminals. Third-party providers implementing `Queryable` must implement the additional methods or rejection stubs.
- Out of scope: async iterable roots, async predicates/selectors or secondary inputs, new remote translations, collection mutation, and changes to operator algorithms.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `query-set-operations`: Replace the sync-only window boundary with shared, flavor-preserving sequence methods, explicit provider rejection, and ordered iterable semantics.

## Impact

Core query types, memory adapters, table forwarding, method-name lists, write-only and scoped guards; Knex, MongoDB, IndexedDB and Google Sheets implementations and client-row adapters; runtime/type tests, consumer fixtures and documentation in `packages/core` and `apps/docs-site`. No new dependencies or plugin entrypoints are required. The existing specification explicitly requires absent SQL methods; this proposal intentionally replaces that policy with callable methods and explicit diagnostics.
