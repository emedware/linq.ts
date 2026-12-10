# TODOs

## Before publish

- add-idb-browser-dogfood - add-packed-consumer-release-checks - add-query-execution-parity - add-dual-path-consumer-guides
- google sheet dogfood finish & smooth

## Whenever

- extensions: other editors than vscode?
- cachedProvider
- graphql provider? other providers?
- review EFlight
- find a way to give whole predicates in placeholders ?
- dates standardization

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
