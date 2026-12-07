# Proposal

## Why

`restructure-executor-hierarchy` left the surface half-renamed: `Executor` (interface) and `AExecutor` (base) name one concept, `CudSource` duplicates `WriteTarget`, and every provider still ships `Crud`-era aliases (`MemCrudProvider`, `KnexCrudSource`, …) beside the canonical `Store`/`Table` names. Tests, READMEs, and the engine capability ladder (`TransactionalCUD` / `ScopedTransactionalCUD` / `hasScopedTransactions`, all universally implemented and unprobed) add further parallel vocabularies for single behaviors. One name per concept keeps the public API learnable and the docs truthful.

## What Changes

- **BREAKING**: Delete `interface Executor`; `AExecutor` is the single executor abstraction (no `implements` clause). `WriteTarget.owner`, `ATable.owner`/`executor()`, transaction `owner`/`ownerOverride` fields retype to `AExecutor<Handle>`. `type CUD<H> = AExecutor<H>` remains as a deprecated alias.
- **BREAKING**: Delete `TransactionalCUD`, `ScopedTransactionalCUD`, and `hasScopedTransactions`; move `beginTransaction` + `beginScopedTransaction` onto `AStore` as the one transaction contract every store implements (`Transaction`/`ScopedTransaction` extend `AExecutor`).
- **BREAKING**: Delete legacy Crud aliases: `MemCrudSource`/`MemCrudProvider`, `KnexCrudSource`/`KnexCrudProvider`/`KnexQueryProvider`, `IndexedDbCrudTarget`/`IndexedDbProvider`/`IndexedDbQueryProvider`; `CudSource`. Update all in-repo tests, READMEs, and docs-site snippets to canonical names.
- **BREAKING**: Delete unused sync-source brands `RoMemSource`/`RwMemSource` (zero non-doc references; `index.ts` doesn't export them).
- Keep `WriteExecutor` (`write-only.ts`) only if referenced outside that file — otherwise inline/delete (verified during apply).
- Refresh stale names in specs (`ACud`/`CUD`/`TransactionalCUD` in `cud-array`, `cud-knex`, `provider-*`) and READMEs (`ACud`, `KnexCrudSource`, …) so docs describe the shipped API.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

(none — pure naming/type-level cleanup, no behavior change; spec *text* refreshed for accuracy but no requirement changes, hence `skip_specs: true`)

## Impact

- Affected code: `packages/core/src/{cud,index,mem,mem-linq,write-only}.ts`, `packages/{knex,idb}/src/index|table|provider.ts`, `packages/google-sheets/src/provider.ts`, `packages/lq/src/plugin.ts`, ~15 test files, `packages/*/README.md`, `apps/docs-site` snippets, `openspec/specs/*` prose.
- Downstream `dist` rebuild required before dependent typechecks (established pattern).
- `add-versioned-cud` (in-progress) references `CUD` only in prose and `TransactionalCUD`-style capability language in tasks; no code dependency — flag the rename there, no merge conflict expected.
