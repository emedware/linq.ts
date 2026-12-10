# Tasks

## 1. Feature contract and dispatch foundation

- [ ] 1.1 Capture current packed base-read, ordered-read, insert, and full-write raw/minified/gzip baselines and existing test failures; verify the baseline report records commands, package versions, and the known CUD ceiling overruns without raising ceilings.
- [ ] 1.2 Add the operation-to-feature ownership manifest from design.md and parser-free registration slots; verify a completeness test accounts for every current memory query method, command kind, and transaction entry.
- [ ] 1.3 Add concrete optional-operation stubs and idempotent registration behind them; verify isolated tests cover exact missing-import errors, no read enumeration or write mutation on disabled operations, roots created before installation, and import-order independence.
- [ ] 1.4 Document the base API, normal query entries, side-effect-only plugin convention, and exact ownership list in apps/docs-site; verify examples distinguish the exported `mem` store value from the `core/mem` module.

## 2. Read feature extraction

- [ ] 2.1 Extract ordering implementations and optional operation handlers into `mem-order`; verify ascending/descending, thenBy, replacement ordering, bindings, and parent immutability tests in both flavors, with a packed ordering-only smoke bundle excluding unrelated families.
- [ ] 2.2 Extract set and grouping implementations into `mem-set` and `mem-group`; verify keyed equality, duplicate handling, grouping projection, countBy/aggregateBy/toLookup semantics, and missing-plugin controls independently.
- [ ] 2.3 Extract local join/groupJoin into `mem-join` and reductions into `mem-aggregate`; verify inner/left/group joins and reduction empty-input/cardinality semantics, plus the independent `join-across` diagnostic.
- [ ] 2.4 Extract `mem-sequence` operations, including helper-generated defaultIfEmpty; verify streaming, one-shot, ordering, iterator, paging, chunk, and zip behavior with only their declared dependencies enabled.
- [ ] 2.5 Remove optional implementation dependencies from DirectQueryable, arrayOpHandlers, async wrappers, and base materializer/helper paths; verify base-only sync and async packed bundles contain no disabled read implementations.
- [ ] 2.6 Update read API tests, runtime-tag examples, provider integration, and apps/docs-site for explicit read plugins; verify a representative documented query runs with narrow imports and with the umbrella once available.

## 3. Write and transaction feature extraction

- [ ] 3.1 Separate shared mutation helpers and deferred write-only command lifecycle from monolithic mem-cud; verify sync/async lifecycle tests retain single execution, count/rows mode rules, source guards, and returning snapshots without loading all handlers.
- [ ] 3.2 Implement `mem-insert`, `mem-update`, and `mem-delete` registrations over stable table shells; verify each plugin alone enables only its operations for arrays/Sets, preserves supported scalar behavior, and rejects disabled commands before mutation.
- [ ] 3.3 Implement `mem-merge` for upsert, mergeFrom, and deleteFrom with private shared helpers; verify matching, duplicate/cardinality handling, source materialization, pre-mutation staging, async-source rejection on sync paths, and no public insert/update/delete capability leakage.
- [ ] 3.4 Split existing async transaction mechanics into `mem-transaction` without adding a sync transaction API; verify commit/rollback/settlement and ownership tests, disabled-operation rollback, and that transaction installation alone enables no mutation handlers.
- [ ] 3.5 Remove implicit optional memory installation from normal async store/API construction and providers' shared imports; verify native remote-provider operations remain usable without memory plugins and a narrow async memory application omits unrelated handlers.
- [ ] 3.6 Update write/transaction tests and apps/docs-site with operation-specific imports, including the deliberate `deleteFrom` to `mem-merge` mapping; verify examples preserve existing mutation and transaction results.

## 4. Public plugin packaging and umbrella

- [ ] 4.1 Add tsdown entrypoints and ESM/CJS/types export mappings for every feature and the export-free side-effect-only `mem` umbrella; remove the public mem-cud mapping and verify package export/type smoke tests.
- [ ] 4.2 Configure accurate emitted-file sideEffects metadata for installers and necessary generated registration chunks; verify packed ESM bundling retains each explicitly imported plugin while an unimported plugin disappears, and packed CJS require installs capabilities correctly.
- [ ] 4.3 Verify `mem` enables all read/write/transaction families, remains order-independent with narrow imports, and excludes `join-across`; run representative umbrella parity tests and a sync umbrella bundle check excluding async memory adapter classes.
- [ ] 4.4 Migrate package examples, active runtime references, relevant fixtures, and apps/docs-site from mem-cud to narrow plugins or `mem`; verify no active public mem-cud usage remains outside archived history and this change's historical discussion.

## 5. LQ compilation and runtime helpers

- [ ] 5.1 Carry required feature metadata through lowering for reads, writes, nested sources, and helper-generated operations; verify compiler tests map each supported emitted operation to its family without generated-string heuristics.
- [ ] 5.2 Inject deduplicated static bare feature imports across all templates and existing imports; verify base-only, ordered-read, ordered-insert, grouping, join/defaultIfEmpty, and mixed-template output in both flavors, with no automatic `mem` or `mem-cud` import.
- [ ] 5.3 Rewire emit helpers to neutral command lifecycle/dispatch and keep parser-free read/write boundaries; verify a compiled insert retains no other write implementations and preserves deferred execution, placeholder single evaluation, bindings, diagnostics, and sourcemap behavior.
- [ ] 5.4 Update LQ build skill guidance, runtime-tag tests, fixture declarations, and apps/docs-site for automatic compiled imports versus manual fluent/runtime-tag imports; verify documented examples and existing supported compile shapes, coordinating without implementing separate group-continuation changes.

## 6. Bundle matrix and final integration verification

- [ ] 6.1 Extend packed fixtures with base-only, ordering-only, insert-only, combined features, full `mem`, and missing-read/write controls; verify plain/minified execution, raw/gzip reporting, absent implementations, parser-free output, self-containment, and isolated negative controls.
- [ ] 6.2 Record measured minified reductions and non-increasing gzip against captured basic-read, ordered-read, and narrow-insert baselines; ratchet their ceilings and verify size gates pass without using full-umbrella growth to raise narrow limits. Report full-memory size separately with justified explicit ceilings.
- [ ] 6.3 Run core, LQ, provider, transaction, binding, and fixture suites plus repository typecheck/build/import/publish checks; verify enabled-feature parity and report any independently reproduced pre-existing failures separately from regressions.
- [ ] 6.4 Run Biome (`pnpm exec biome check .`) and resolve change-related issues; verify apps/docs-site covers every changed API/import/error and builds successfully with executable examples.
- [ ] 6.5 Review implementation against every delta scenario and inspect retained packed module graphs for both sync and async narrow applications; verify no hidden umbrella dependency, public mem-cud alias, dynamic runtime loading, or unintended edits to other active OpenSpec changes remain.
