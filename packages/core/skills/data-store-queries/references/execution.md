# Execution reference

Executable source: `apps/docs-site/examples/datastore-quickstart.ts`.
Guide: `/data-stores/execution`.

## Binding

`.bind({ name })` snapshots scalar outer values (`number | string | boolean | null | undefined`)
at composition. Unbound free identifiers fail at parse time naming the missing key.
Lambda parameters shadow bind keys.

## Inspection

- `toSQL()` → `{ sql, bindings }` — quoted values, zero statements executed.
- `toQueryPlan()` → `[{ sql, bindings }]` — single statement today.
- Knex `executedQueries` budgets count actually-executed statements (see `/knex/diagnostics`).

## Writes and transactions

- `store.execute(target, command)` / `executeReturning` — kinds: `insert`, `update`,
  `delete`, `deleteFrom`, `upsert`, `mergeFrom`.
- `beginTransaction()` stages on one connection; `commit()` applies, `rollback()`
  discards; settled transactions reject before mutation.
- Full-table `update`/`delete` with `{}` needs `allowFullTable: true`; `expected: 'one'`
  rejects 0 or 2+ matches.

## Unsupported expressions

Reject explicitly at composition — never partial rows. Rule of thumb: key/column
comparisons lower to SQL or `IDBKeyRange`; method calls and non-indexed shapes
filter client-side (IDB) or reject (Knex) — check the provider guide before
assuming pushdown.

## What the library does not do

- No entity tracking — rows are snapshots.
- No automatic relationship loading — joins are explicit.
- No cross-connection magic — cross-context joins need the `join-across` opt-in.
