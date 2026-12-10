# Proposal

## Why

Existing operator and compiled-Knex tests cover many individual cases, but first-release confidence also needs a shared set of end-to-end scenarios across execution modes. SQLite is already available through Knex, so this needs no additional SQL provider.

## What Changes

- Add deterministic shared read/write scenarios for fluent, runtime lq, and actual build-plugin compiled lq on memory and Knex/SQLite.
- Verify explicit binding, continuations, grouping, joins, write outcomes, transaction rollback, and SQL parameterization with independent expected results.
- Expose a standalone local parity command and runnable SQLite report/write example; include it in release verification when available.

## Capabilities

### New Capabilities

- `query-execution-parity`: Add deterministic shared read/write scenarios for fluent, runtime lq, and actual build-plugin compiled lq on memory and Knex/SQLite.

### Modified Capabilities

None. Existing behavior contracts remain unchanged; these capabilities define externally runnable verification and dogfood workflows.

## Impact

packages/lq tests, Knex SQLite test support, a small example fixture, and documentation. No new provider, language feature, or publication change. Existing semantic specs remain authoritative.

