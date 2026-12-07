# Tasks

## 1. Generic LQ lowering (no duplication)

- [ ] 1.1 Parameterize `DesugarPlan/LqResult/buildWriteSource/constructLqWrite` over `Async extends boolean` with async defaults; verify async LQ suites green with no lowering changes.
- [ ] 1.2 Add sync source-materialization edge (`toMergeSource`/`readLqInsertSource` sync variants, async-source rejection before mutation); verify constant and source-driven updates/deletes/inserts against sync tables.

## 2. Sync entry and plugin

- [ ] 2.1 Add sync LQ entry (`lqSync` tag + `constructLqWriteSync`) sharing parser/analysis/inlining; verify grammar parity and clause-index diagnostics.
- [ ] 2.2 Extend plugin `emitWriteCall`/validation for sync with single-evaluation placeholder parity; verify runtime/compile parity.

## 3. Verification and docs

- [ ] 3.1 Sync LQ tests: reads over sync roots, all write heads, `writeOptions` sync (incl. `allowFullTable`), result-mode parity, rejection of async roots/sources, scoped sync-transaction dispatch.
- [ ] 3.2 Run `pnpm typecheck`, lq + core suites, `npx biome check .`; update docs-site LQ pages and `packages/lq/README.md`.
- [ ] 3.3 Run `openspec validate add-sync-lq --strict` and reconcile every scenario.
