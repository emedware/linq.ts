# Proposal

## Why

Mixed memory and SQL joins require manual materialization today. Two independent Knex sources can also silently resolve the inner table on the outer connection, producing incorrect results or a database error.

## What Changes

- Add an explicit async cross-source join API for local and remote inputs, including two independent remote sources. Support inner and left joins with bounded execution.
- Let a destination provider fetch candidates using bound keys or join with a small bound relation when it can preserve the requested semantics. Support composite equality and equality plus an additional match condition. Use bounded local evaluation when pushdown is unavailable or unsuitable.
- Choose execution from provider capabilities, transfer budgets and available cardinality information. Use exact counts only when the caller supplies them or the inputs are already available.
- **BREAKING** Reject direct Knex joins between different execution contexts up front. Direct callers can migrate to the explicit API or explicitly materialize.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `query-joins` adds explicit cross-source execution, match semantics, strategy selection and limits.
- `knex-composable-subqueries` constrains native composition to a shared execution context.
- `provider-knex` defines supported pushdown capabilities and aligns documented composition limits with current behavior.

## Impact

Affects the core join API and Knex provider, with documentation and SQLite/PostgreSQL coverage. The initial scope covers inner and left joins and independent reads. Distributed snapshots, new LQ syntax, and automatic temporary-table staging are outside this change.
