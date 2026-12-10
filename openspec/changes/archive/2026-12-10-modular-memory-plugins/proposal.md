# Proposal

## Why

The compiled sync fixture still includes every read operator through a live query class, while an insert opt-in retains all write runners. Before first publish, define explicit memory feature plugins so applications pay for the features they enable.

## What Changes

- **BREAKING**: Make optional in-memory read and write families require side-effect plugin imports on both sync and async memory paths. Keep factories, basic streaming queries, basic terminals, bindings, and ordinary materialization in the base runtime.
- Introduce `mem-order`, `mem-set`, `mem-group`, `mem-join`, `mem-aggregate`, `mem-sequence`, `mem-insert`, `mem-update`, `mem-delete`, `mem-merge`, and `mem-transaction` plugin subpaths with actionable missing-plugin errors.
- Add `import '@linq.ts/core/mem'` as the side-effect-only umbrella enabling every memory feature. It exports no query API and excludes the separate cross-provider `join-across` plugin.
- **BREAKING**: Remove the public `mem-cud` subpath rather than retain a compatibility barrel. Query factories and store values remain at their normal API entries.
- Compile sync LQ templates with static imports of only the memory plugins their emitted operations require. Async compilation SHALL inject no memory plugins because its targets can be Knex or other providers; async memory applications import their plugins explicitly. Emit helpers must not enable features implicitly.
- Establish packed-package bundle fixtures proving plugin retention, feature absence, sync isolation, and savings for both read and narrow-write applications.

## Capabilities

### New Capabilities

- `memory-feature-plugins`: Feature ownership, registration behavior, side-effect-only umbrella, diagnostics, and plugin isolation.

### Modified Capabilities

- `sync-read-entry`: Replace all-reads-by-default and monolithic write opt-in with granular plugin prerequisites and compiler-injected feature imports.
- `sync-bundle-diet`: Replace full-write marker expectations with base, narrow feature, and umbrella bundle controls.
- `cud-collapse`: Keep concrete roots and normal API entrypoints while explicitly allowing memory feature dispatch registration and requiring write plugins.
- `lq-build-plugin`: Collect feature requirements during sync lowering and inject deduplicated static plugin imports; leave async provider selection and memory opt-ins to the application.
- `sync-cud`: Make existing synchronous write behavior conditional on the corresponding plugin and remove `mem-cud` packaging assumptions.

## Impact

Touches core query/runtime dispatch, memory stores and transactions, package exports and side-effect metadata, LQ emit entrypoints/compiler, fixtures, provider integration tests, examples, build skill guidance, and `apps/docs-site`. Existing query results, deferred execution, mutation atomicity, bindings, transaction semantics, and sync/async return types remain the behavior contract once features are enabled. No changes to remote-provider SQL lowering, cross-source join policies, or LQ grammar are proposed. Related in-flight group-continuation and versioned-CUD changes must share the feature manifest without expanding this change's scope.
