# Proposal

## Why

Local analytical datasets need relational joins and grouped aggregates without a backend or downloading results into JavaScript before computing. A DuckDB WASM provider extends the browser beyond the existing memory and IndexedDB execution models.

## What Changes

- Add an independently imported `@linq.ts/duckdb-wasm` read-only provider using the shared asynchronous query contract and explicit binding rules.
- Support parameterized relational queries, computed projections, joins, grouping, aggregate terminals, and batch-backed iteration over caller-prepared relations.
- Add injected asynchronous DuckDB connection, Arrow decoding, browser worker setup examples, and resource lifecycle management.
- Reject unsupported expressions and query shapes before execution; require explicit materialization for local evaluation.
- Add compiler, parity, lifecycle, integration, and package-boundary coverage plus an apps/docs-site setup tutorial and capability matrix.
- Exclude writes, writable table roots, transactions, automatic cross-source transfers, and generic remote-query protocols. Keep the existing Knex provider and its behavior.

## Capabilities

### New Capabilities

- `provider-duckdb-wasm`: Read-only LINQ execution against DuckDB WASM, including translation boundaries, result semantics, diagnostics, and execution lifecycle.

### Modified Capabilities

None. Existing Knex, expression, binding, and join-across requirements remain unchanged. The SQL-specific remote-expression-compiler specification does not impose SQL translation on HTTP or document providers.

## Impact

New `packages/duckdb-wasm` package, workspace build/test registration where required, package README, and `apps/docs-site` provider documentation. Reuse `@linq.ts/core/provide` parsing and contracts. Provider dependencies remain outside core and the default memory bundle. No migration of existing callers is required. Each of the three provider changes is independently implementable; a wholesale SQL compiler extraction is not a prerequisite.

## Entry-point conformance

This change SHALL conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md), proposed by add-provider-entrypoint-separation. DuckDB-wasm default entry owns direct queries. Keep future synchronization exports separate if introduced. This reference adds no push/pull implementation to the current read-provider scope.
