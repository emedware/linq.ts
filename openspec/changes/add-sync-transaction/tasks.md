# Tasks

## 1. Generic transaction contracts (no duplication)

- [ ] 1.1 Parameterize `Transaction/BoundTable/guardScopedQuery/runTransaction` over `Async extends boolean` with `Async=true` defaults; verify async suites green with no call-site changes.
- [ ] 1.2 Add sync transaction class sharing the staged-copy implementation (`stagingFor`, commit swap, rollback clear); verify staged visibility, aliasing, settlement rejection, sync-iterator guards.

## 2. Sync store helper and surface

- [ ] 2.1 Add sync `transaction(targets, callback)` with shared validation/binding/settlement; verify success commit, throw rollback, `AggregateError` parity, nesting rejection.
- [ ] 2.2 Re-export sync store/transaction surface from `core/sync`.

## 3. Verification and docs

- [ ] 3.1 Sync transaction tests: staged insert/update/delete/merge visibility, commit/rollback, aliases, escaped queries, mixed array/Set roots.
- [ ] 3.2 Run `pnpm typecheck`, core suites, `npx biome check .`; update docs-site transaction pages.
- [ ] 3.3 Run `openspec validate add-sync-transaction --strict` and reconcile every scenario.
