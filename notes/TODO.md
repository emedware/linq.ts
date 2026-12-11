# TODOs

## Before publish

- add-idb-browser-dogfood - add-packed-consumer-release-checks - add-query-execution-parity
- google sheet dogfood finish & smooth

## Whenever

- extensions: other editors than vscode?
- cachedProvider
- graphql provider? other providers?
- review EFlight
- find a way to give whole predicates in placeholders ?
- dates standardization
- docs-site -> /data-stores/execution `## Unsupported expressions` is a roadmap generator

## Provider write support (RW follow-up)

The initial PostgREST, DuckDB WASM, and MongoDB provider specs cover reads only.
All three backends support writes; their W part of RW still has to be implemented
in follow-up changes using the shared writable-root/CUD contracts.

- [ ] PostgREST: implement insert, update, delete, and supported upsert operations
  for writable exposed resources, respecting database permissions and resource
  capabilities. Define affected counts and returning-row behavior; do not imply
  transactions spanning separate HTTP requests.
  See [read-provider proposal](../openspec/changes/add-postgrest-provider/proposal.md)
  and [PostgREST write support](https://docs.postgrest.org/en/stable/references/api/tables_views.html).
- [ ] DuckDB WASM: implement insert, update, delete, and supported upsert operations
  for writable tables on the injected connection. Define affected counts,
  returning-row behavior, and transaction capabilities separately from read-only
  views or file-backed relations.
  See [read-provider proposal](../openspec/changes/add-duckdb-wasm-provider/proposal.md)
  and [DuckDB WASM data ingestion](https://duckdb.org/docs/stable/clients/wasm/data_ingestion).
- [ ] MongoDB: implement insert, update, delete, and upsert operations, preserving
  BSON values and document identity. Define affected counts, returning-row
  behavior, and explicit session/transaction capabilities for supported deployments.
  See [read-provider proposal](../openspec/changes/add-mongodb-provider/proposal.md)
  and [MongoDB write operations](https://www.mongodb.com/docs/drivers/node/current/reference/quick-reference/).

## Questions

### js -> sql

Does knex manage `aSet.has` as well as `anArray.includes` and have them written as ` IN ` in sql?

---

There is no `aSet.has(...)` / `anArray.includes(...)` -> `IN` lowering. What exists:

- `contains(str, search)` in `core/src/operations.ts:61` is __string__ `str.includes(search)` — lowered in `knex/src/engine.ts:334-351` to `INSTR(col,?)>0` / `LIKE ?` (`contains/startsWith/endsWith`). Receiver is a string column, not an array/Set.
- `contains(value)` on the terminal side (`knex/src/index.ts:480`, `core/src/mem-linq.ts:323`) is a __whole-row probe__ — on knex it materializes and compares client-side (`stableKey`), not `WHERE ... IN`.
- The only `WHERE ... IN` emission is internal set-op plumbing: `knex/src/index.ts:662,717` — `intersectBy/exceptBy` over *another KnexQueryable's projected key subquery* (`whereIn(col, subquery)` / `whereNotIn`). No value-list form, no `DbOperator('in',...)` in `lx-types.ts:196-200` / `engine.ts:156-373`.

So e.g. `.where(u => ids.includes(u.id))` fails at composition: `nodes.ts:415-422` parses `ids.includes(...)` as `DbOperator('includes', DbVariable('ids'), ...)` — then `engine.ts:370` throws `Unsupported expression for Knex: 'includes'`. Same for `.has` — there is no `has` member in the expression grammar (`mem-impl-common.ts:42-49` `HasProbe.has` is a mem set-combinator fast path only — `intersect/except/union` consult it, `where` never does).

How is `IN` expressed in the CB (`where` predicate language)? It isn't — no `in` operator, no value-list `whereIn`, no collection-membership callee. Options today:

1. `||`-chain: `.where(u => u.id===1 || u.id===2 || ...)` — works, bound params, single statement.
2. subquery membership: `intersectBy(otherKnexQueryable, key)` / `exceptBy(...)` — the one true `WHERE key IN (SELECT ...)` / `NOT IN` path.
3. materialize the list side: `toArray()` the ids (or hold a local array) and filter client-side / `fromRowsClient`.
