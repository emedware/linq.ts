# Tasks

## 1. Shared query contract and memory adapters

- [x] 1.1 Move missing sequence signatures into `QueryableShape` with flavor-preserving and output-inferred results; rename sync-only method lists and remove obsolete duplicate declarations. Add compile-time cases for generic Queryable/SyncQueryable chains and chunk/zip/selectMany inference; verify with `pnpm typecheck` after all interface implementers are updated.
- [x] 1.2 Implement missing `MemQueryable` methods by wrapping existing sync pipeline results, retaining zip/selectMany input guards. Add runtime coverage for every operator on sync/async roots and derived where/select chains, actual promise versus plain terminals, async iteration, partial predicates, empty inputs and unequal zip lengths; verify focused core tests pass.
- [x] 1.3 Extend normal table read declarations/forwarding and remove `MemTable` sync-extras forwarding and obsolete extras types. Test writable async and sync roots, root-to-derived chains, owner provenance and source non-mutation; verify async root terminals really return promises.
- [x] 1.4 Add Set insertion-order and duplicate-preserving append/prepend cases plus generator deferral/one-shot regressions. Confirm mem-sequence missing-plugin diagnostics remain actionable and selectMany remains base using focused tests and the feature manifest test.
- [x] 1.5 Update core README and affected API comments with shared sequence availability, Set semantics, plugin requirements and async return correction; verify documented examples match the new runtime and types.

## 2. Providers and guarded query surfaces

- [x] 2.1 Add explicit unsupported methods to native Knex, MongoDB, IndexedDB and Sheets queries while retaining existing supported translations. Replace absent-method assertions with operator/provider diagnostic checks and execution-spy checks proving no implicit fetch; verify each provider's focused capability tests and ordered Knex reversal regression pass.
- [x] 2.2 Complete Knex and MongoDB client-row adapter forwarding through the async memory adapter. Test sequence chaining after existing explicit client-evaluation boundaries and confirm promise terminals and equivalent local results.
- [x] 2.3 Update write-only sync/async guards, cross-join guards and scoped combinator lists for the shared sequence surface. Add regressions proving all affected methods preserve existing read/scope restrictions; verify focused guard tests and method-list completeness checks pass.
- [x] 2.4 Update provider-facing documentation for required methods or rejection stubs, and update `apps/docs-site` snippets/search/pages that describe sync-only operators. Include awaited memory chains and explicit materialization guidance; verify `pnpm check:docs` passes.

## 3. Integration verification

- [x] 3.1 Run `pnpm typecheck`, `pnpm test` and `pnpm check`; resolve regressions and confirm all first-party Queryable implementations compile and existing operator behavior remains intact.
- [x] 3.2 Run packed consumer and sync bundle checks through `pnpm verify:release`; confirm generic output types survive publication and sync/narrow-feature bundles retain feature isolation without the async stack.
- [x] 3.3 Run `pnpm exec biome check .` and review `apps/docs-site` against the final API, rerunning `pnpm check:docs`; verify no obsolete sync-only availability claims remain in affected user guidance.
