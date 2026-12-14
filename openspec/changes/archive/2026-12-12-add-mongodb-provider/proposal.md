# Proposal

## Why

Applications using document storage cannot currently reuse the LINQ query surface for server-side aggregation. A MongoDB provider adds a non-SQL compilation target with explicit missing-field, array, and BSON boundaries.

## What Changes

- Add an independently imported `@linq.ts/mongodb` read-only provider using the shared asynchronous query contract and explicit binding rules.
- Support aggregation-pipeline filtering, projections, sorting, paging, grouping, scalar aggregates, and same-database equality joins.
- Add injected database handle, cursor lifecycle, BSON preservation, and pipeline diagnostics.
- Reject unsupported expressions and query shapes before execution; require explicit materialization for local evaluation.
- Add compiler, parity, lifecycle, integration, and package-boundary coverage plus an apps/docs-site setup tutorial and capability matrix.
- Exclude writes, writable table roots, transactions, automatic cross-source transfers, and generic remote-query protocols. Keep the existing Knex provider and its behavior.

## Capabilities

### New Capabilities

- `provider-mongodb`: Read-only LINQ execution against MongoDB, including translation boundaries, result semantics, diagnostics, and execution lifecycle.

### Modified Capabilities

None. Existing Knex, expression, binding, and join-across requirements remain unchanged. The SQL-specific remote-expression-compiler specification does not impose SQL translation on HTTP or document providers.

## Impact

New `packages/mongodb` package, workspace build/test registration where required, package README, and `apps/docs-site` provider documentation. Reuse `@linq.ts/core/provide` parsing and contracts. Provider dependencies remain outside core and the default memory bundle. No migration of existing callers is required. Each of the three provider changes is independently implementable; a wholesale SQL compiler extraction is not a prerequisite.
