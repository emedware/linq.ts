# Proposal

## Why

The direct-CUD layer (`directCrud()` + `overProto` + `WRITE_TARGET_BINDING`) works but carries disproportionate machinery: Proxy views, dynamic members, owner-shim receivers, and a separate engine/provider split that every new provider must re-learn. CUD semantics are stable; the composition plumbing is the friction. Collapsing direct writes into the stores themselves removes that layer and makes every root a table (queryable + verbs) by construction — no read-only roots remain.

## What Changes

- **BREAKING**: Remove the `directCrud(provider)` composition step. Every root returned by `from()`/`table()`/`store()` is a table exposing `insert/update/delete/upsert/mergeFrom` (+ `*Get`) natively; `directCrud`, `overProto`, and the `WRITE_TARGET_BINDING` dispatch path are removed.
- **BREAKING**: Introduce `AStore` (store base: `execute`/`executeReturning` + `transaction(targets, callback)`) and `ATable` (table base: query behavior + write verbs) in `/provide`; all providers (`mem`, `knex`, `idb`, `sheets`, ...) build on them directly.
- **BREAKING**: Terminology normalization across code and docs: `provider` (knex/idb/sheets/mem module), `store` (a db connection / singleton, ex-`ACud`), `table` (writable root, ex-`MemCrudSource`/`KnexCrudTarget`/etc).
- **BREAKING**: No read-only roots. Every entry-point root is a table; verb misuse on non-writable entries throws at run time (no type-level read-only split).
- `WriteOnlyQuerySource` remains for deferred LQ writes; using one as a read source throws only at run time (no static exclusion).
- Replace polymorphic `doExecute(target, command, result)` with a single generic execution path exposed/used by all stores (no per-result overload dispatch).
- Core entrypoints: `./` exports the memory-store-instance as `mem` plus `from` as sugar; `./sync` exposes a sync-only `from` over a mem `QueryableSync`; `./provide` unchanged.
- Broad doc review for the new terminology; code renames follow the collapse.
- Any surviving Proxy/binding/dynamic-member exception must be justified individually.

## Capabilities

### New Capabilities

- `cud-collapse`: integrated direct-CUD stores and tables with native verbs, transactions, and entrypoints, without Proxy/binding/dynamic members.

### Modified Capabilities

- `cud-array`: engine/provider separation and `directCrud` wrapping are removed; memory roots are tables natively.
- `direct-transactions`: `transaction(targets, callback)` moves onto the store; no composed-view capability probe.
- `cud-knex`: Knex tables and declared-target transactions are native; no `directCrud` composition.
- `write-only-query-source`: write-only exclusion stays run-time-only with no static type split.

## Impact

- Affected code: `packages/core/src/{cud,direct-crud,direct,mem,provide,index}.ts`, `utils.ts` (`overProto`/`cached1` if orphaned), all providers (`knex`, `idb`, `google-sheets`), `packages/lq` LQ lowering (binding probe → native table path), tests using `directCrud(...)`, docs-site CUD/provider pages.
- Affected APIs: removal of `directCrud`, `DirectProvider`, `overProto`, `WRITE_TARGET_BINDING`/`getWriteBinding` public path, read-only root types; `ACud` → `AStore` (+ `ATable`) rename/shape; new `./sync` entry; `./` `mem` export.
- Systems: LQ write dispatch, transaction settlement guards, docs build, publish fence (`./direct` export removal).
