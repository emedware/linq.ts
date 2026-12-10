# Tasks

## 1. Feature contract and dispatch foundation

- [x] 1.1 Capture current packed base-read, ordered-read, insert, and full-write raw/minified/gzip baselines and existing test failures; verify the baseline report records commands, package versions, and the known CUD ceiling overruns without raising ceilings.
- [x] 1.2 Add the operation-to-feature ownership manifest from design.md and parser-free registration slots; verify a completeness test accounts for every current memory query method, command kind, and transaction entry.
- [x] 1.3 Add concrete optional-operation stubs and idempotent registration behind them; verify isolated tests cover exact missing-import errors, no read enumeration or write mutation on disabled operations, roots created before installation, and import-order independence.
- [x] 1.4 Document the base API, normal query entries, side-effect-only plugin convention, and exact ownership list in apps/docs-site; verify examples distinguish the exported `mem` store value from the `core/mem` module.

## 2. Read feature extraction

- [x] 2.1 Extract ordering implementations and optional operation handlers into `mem-order`; verify ascending/descending, thenBy, replacement ordering, bindings, and parent immutability tests in both flavors, with a packed ordering-only smoke bundle excluding unrelated families.
- [x] 2.2 Extract set and grouping implementations into `mem-set` and `mem-group`; verify keyed equality, duplicate handling, grouping projection, countBy/aggregateBy/toLookup semantics, and missing-plugin controls independently.
- [x] 2.3 Extract local join/groupJoin into `mem-join` and reductions into `mem-aggregate`; verify inner/left/group joins and reduction empty-input/cardinality semantics, plus the independent `join-across` diagnostic.
- [x] 2.4 Extract `mem-sequence` operations, including helper-generated defaultIfEmpty; verify streaming, one-shot, ordering, iterator, paging, chunk, and zip behavior with only their declared dependencies enabled.
- [x] 2.5 Remove optional implementation dependencies from DirectQueryable, arrayOpHandlers, async wrappers, and base materializer/helper paths; verify base-only sync and async packed bundles contain no disabled read implementations.
- [x] 2.6 Update read API tests, runtime-tag examples, provider integration, and apps/docs-site for explicit read plugins; verify a representative documented query runs with narrow imports and with the umbrella once available.

## 3. Write and transaction feature extraction

- [x] 3.1 Separate shared mutation helpers and deferred write-only command lifecycle from monolithic mem-cud; verify sync/async lifecycle tests retain single execution, count/rows mode rules, source guards, and returning snapshots without loading all handlers.
- [x] 3.2 Implement `mem-insert`, `mem-update`, and `mem-delete` registrations over stable table shells; verify each plugin alone enables only its operations for arrays/Sets, preserves supported scalar behavior, and rejects disabled commands before mutation.
- [x] 3.3 Implement `mem-merge` for upsert, mergeFrom, and deleteFrom with private shared helpers; verify matching, duplicate/cardinality handling, source materialization, pre-mutation staging, async-source rejection on sync paths, and no public insert/update/delete capability leakage.
- [x] 3.4 Split existing async transaction mechanics into `mem-transaction` without adding a sync transaction API; verify commit/rollback/settlement and ownership tests, disabled-operation rollback, and that transaction installation alone enables no mutation handlers.
- [x] 3.5 Remove implicit optional memory installation from normal async store/API construction and providers' shared imports; verify native remote-provider operations remain usable without memory plugins and a narrow async memory application omits unrelated handlers.
- [x] 3.6 Update write/transaction tests and apps/docs-site with operation-specific imports, including the deliberate `deleteFrom` to `mem-merge` mapping; verify examples preserve existing mutation and transaction results.

## 4. Public plugin packaging and umbrella

- [x] 4.1 Add tsdown entrypoints and ESM/CJS/types export mappings for every feature and the export-free side-effect-only `mem` umbrella; remove the public mem-cud mapping and verify package export/type smoke tests.
- [x] 4.2 Configure accurate emitted-file sideEffects metadata for installers and necessary generated registration chunks; verify packed ESM bundling retains each explicitly imported plugin while an unimported plugin disappears, and packed CJS require installs capabilities correctly.
- [x] 4.3 Verify `mem` enables all read/write/transaction families, remains order-independent with narrow imports, and excludes `join-across`; run representative umbrella parity tests and a sync umbrella bundle check excluding async memory adapter classes.
- [x] 4.4 Migrate package examples, active runtime references, relevant fixtures, and apps/docs-site from mem-cud to narrow plugins or `mem`; verify no active public mem-cud usage remains outside archived history and this change's historical discussion.

## 5. LQ compilation and runtime helpers

- [x] 5.1 Carry required feature metadata through sync lowering for reads, writes, nested sources, and helper-generated operations; verify compiler tests map each supported sync emitted operation to its family without generated-string heuristics, and default/explicit async compilation injects no memory plugins.
- [x] 5.2 Inject deduplicated static bare feature imports only for `flavor: 'sync'`, across all templates and existing imports; verify base-only, ordered-read, ordered-insert, grouping, join/defaultIfEmpty, and mixed-template output. For default/explicit async, verify Knex queries gain no memory imports, explicit application imports remain intact, and async memory queries without opt-in report missing capabilities. Neither flavor auto-imports `mem` or `mem-cud`.
- [x] 5.3 Rewire emit helpers to neutral command lifecycle/dispatch and keep parser-free read/write boundaries; verify a compiled sync insert retains no other write implementations and async helper graphs install no memory plugin, while both flavors preserve deferred execution, placeholder single evaluation, bindings, diagnostics, and sourcemap behavior.
- [x] 5.4 Update LQ build skill guidance, runtime-tag tests, fixture declarations, and apps/docs-site for automatic sync-compiled imports versus explicit async-memory, fluent, and runtime-tag imports; verify documented examples and existing supported compile shapes, coordinating without implementing separate group-continuation changes.

## 6. Bundle matrix and final integration verification

- [x] 6.1 Extend packed fixtures with base-only, ordering-only, insert-only, combined features, full `mem`, and missing-read/write controls; verify plain/minified execution, raw/gzip reporting, absent implementations, parser-free output, self-containment, and isolated negative controls.
- [x] 6.2 Record historical raw/minified/gzip differences and verify narrow bundles are smaller than full-memory equivalents with unrelated implementations absent. Keep current per-entry regression guards; historical clamp misses are accepted for this milestone, with further reduction deferred.
- [x] 6.3 Run core, LQ, provider, transaction, binding, and fixture suites plus repository typecheck/build/import/publish checks; verify enabled-feature parity and report any independently reproduced pre-existing failures separately from regressions.
- [x] 6.4 Run Biome (`pnpm exec biome check .`) and resolve change-related issues; verify apps/docs-site covers every changed API/import/error and builds successfully with executable examples.
- [x] 6.5 Review implementation against every delta scenario and inspect retained packed module graphs for both sync and async narrow applications; verify no hidden umbrella dependency, public mem-cud alias, dynamic runtime loading, or unintended edits to other active OpenSpec changes remain.

## Archive review findings (2026-12-10)

- Verification passed: root Biome, typecheck, 637 tests, docs-site build, import/publish/grammar checks, and 11 refreshed packed-fixture tests before review fixes.
- Reopened 6.2 and 6.5: refreshed base bundle is 17132 minified / 5070 gzip bytes and ordered-read is 17846 / 5311, exceeding the captured 16624 / 5036 baseline. Current ceilings do not enforce the required reductions. No baseline or acceptance requirement has been weakened.
- Fixed an implicit transaction opt-in found during review: the normal async store now imports a pure guard rather than the side-effect installer, with a fresh-process regression test. Updated docs-site fixture descriptions and measured sizes.
- Archive remains blocked until bundle reductions and matching baseline regression gates satisfy the delta specs.
- Post-fix verification: 638 root tests and 11 refreshed packed-fixture tests pass; Biome, docs-site build, and strict change validation pass. Final typecheck is run after fixture builds to avoid concurrent dist-cleaning races. No main specs were synced and no archive was performed.

## Completion decision (2026-12-10)

- User explicitly accepted historical size-clamp misses and requested archiving after small fixes. This supersedes the earlier archive block and strict historical size acceptance in 6.2; measured baseline regressions remain documented rather than hidden.
- Current narrow minified sizes are 17132 bytes (base), 17846 (order), and 24899 (insert), versus 36748 for the compiled full-memory write control. Insert-only is also below the previous monolithic write baseline of 31872 bytes.
- 6.5 review is complete, including the fixed implicit transaction installation, provider-neutral async compilation, feature isolation, and fresh-process/packed checks. Remaining base/ordering overhead is follow-up optimization.
- Final verification: Biome, typecheck, 638 root tests, 11 packed-fixture tests, docs-site build, import/publish/grammar checks, and strict change validation passed.
