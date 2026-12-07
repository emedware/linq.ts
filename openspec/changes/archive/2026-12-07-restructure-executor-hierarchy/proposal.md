# Proposal

## Why

The executor hierarchy accumulated three overlapping names for one concept: `CUD` (legacy provider contract), `AStore` (store base with `execute`/`executeReturning` inlined), and `ACud` (a second base with the same methods plus a `count|rows` `doExecute` split). Tables carry two semi-redundant identity fields (`store` + `owner: object`) plus a `provenance` fallback that duplicates the store in every live construction site. Cleanup in progress (removing the unused `Row` type param, collapsing `owner` to the store) surfaced that the right end state is a single executor abstraction both stores and transactions share.

## What Changes

- **BREAKING**: Rename `ACud` to `AExecutor` and make it the single executor base: owns `execute`/`executeReturning`, `supportsWriteReturning` default, `assertWriteAllowed` guard, and the `count|rows` `doExecute` overload split.
- **BREAKING**: `AStore<Handle>` extends `AExecutor<Handle>` (keeps `transaction(targets, callback)`, `beginTransaction`).
- **BREAKING**: `ATable<Entry, Handle>` types `store: AStore<Handle>` (public readonly, constructed directly — no `owningStore` private field) and `owner: AExecutor<Handle>`; the `provenance` constructor param and `?? owningStore` fallback are removed from `MemTable`, `KnexTable`, `IndexedDbTable`, `SheetsTable`.
- **BREAKING**: Transactions (`MemTransaction`, `KnexTransaction`, `IndexedDbTransaction`, `GoogleSheetsTransaction`, `BoundTable.executor`) are executors: `BoundTable` binds `owner` to the base table's owner and dispatches through the live transaction; transaction `owner` types move from `CUD<Handle>` to `Executor<Handle>`.
- Remove dead shadow-receiver scaffolding (`isShadowReceiver`, `__knexConn` receiver sniffing, composed-view owner forwarding) left over from the `directCrud` collapse — no live call site constructs them (verified: only `store.from`/`table(...)` construct tables).
- Rename `Executor` interface notes: `CUD` remains as a deprecated alias of `Executor` (or is removed, decided in design); `WriteTarget.owner` is typed `Executor<Handle>`.

## Capabilities

### New Capabilities

(none — pure type-level restructure)

### Modified Capabilities

(none — no spec-level behavior changes; requirements in `cud-array`, `cud-knex`, `provider-indexeddb`, `provider-google-sheets`, `direct-transactions` keep passing unchanged)

## Impact

- Affected code: `packages/core/src/{cud,table,store,bound-table,mem}.ts`, `packages/knex/src/index.ts`, `packages/idb/src/{table,provider}.ts`, `packages/google-sheets/src/provider.ts`, `packages/lq/src/plugin.ts` (stub), `packages/core/src/{index,provide}.ts` barrels, `packages/core/tests/mem-crud.test.ts` (fake owner cast).
- Public API: `ACud` → `AExecutor` rename, `ATable.store`/`owner` types narrowed, `provenance` params removed, `Executor` exported from `/provide` and `/` barrels. Downstream `dist` rebuild required for cross-package typecheck.
- No runtime behavior change: guards compare the same identities; tests (487 core + provider suites) must pass unchanged.
