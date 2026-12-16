# Proposal

## Why

Browser applications need deferred LINQ queries over a PostgreSQL-backed HTTP API without direct database access. A PostgREST provider adds this deployment model while making endpoint query limits explicit.

## What Changes

- Add an independently imported `@linq.ts/postgrest` read-only provider using the shared asynchronous query contract and explicit binding rules.
- Support HTTP filtering, field projection, ordering, paging, counts, bounded element access, and request diagnostics.
- Add injected fetch transport, dynamic authentication headers, URL encoding, server pagination, and typed HTTP errors.
- Reject unsupported expressions and query shapes before execution; require explicit materialization for local evaluation.
- Add compiler, parity, lifecycle, integration, and package-boundary coverage plus an apps/docs-site setup tutorial and capability matrix.
- Exclude writes, writable table roots, transactions, automatic cross-source transfers, and generic remote-query protocols. Keep the existing Knex provider and its behavior.

## Capabilities

### New Capabilities

- `provider-postgrest`: Read-only LINQ execution against PostgREST, including translation boundaries, result semantics, diagnostics, and execution lifecycle.

### Modified Capabilities

None. Existing Knex, expression, binding, and join-across requirements remain unchanged. The SQL-specific remote-expression-compiler specification does not impose SQL translation on HTTP or document providers.

## Impact

New `packages/postgrest` package, workspace build/test registration where required, package README, and `apps/docs-site` provider documentation. Reuse `@linq.ts/core/provide` parsing and contracts. Provider dependencies remain outside core and the default memory bundle. No migration of existing callers is required. Each of the three provider changes is independently implementable; a wholesale SQL compiler extraction is not a prerequisite.
