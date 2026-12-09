# Tasks

## 1. Resolver seam and option types

- [ ] 1.1 Add the module-level cross-source resolver seam in core (default stub throws "no join-across configured" naming the subpath import) and verify a cross-context `join()` without the entry throws before SQL with zero statements executed.
- [ ] 1.2 Split `JoinAcrossPolicy` (strategy, allowTransfer, limits, onMetrics sink) from `JoinAcrossRequest` (policy plus mode, match, known/estimated sizes) and verify a size field on the policy type fails `tsc`.
- [ ] 1.3 Add the optional trailing `crossSource?: JoinAcrossRequest` parameter to `join()` on `QueryableShape`, `AQueryTable`, and each provider impl, and verify existing `join()` calls compile unchanged plus a new per-join box typechecks.

## 2. Store policy and global configuration

- [ ] 2.1 Add the optional `JoinAcrossPolicy` slot on `AStore` with transactions snapshotting the parent policy at `beginTransaction`, and verify store policy overrides global defaults while a per-join request wins over both.
- [ ] 2.2 Move `join-across.ts` runner imports out of the `index`/`provide` barrels behind a new `@linq.ts/core/join-across` subpath export, keeping only the stub, seam types, and policy types in the default bundle, and verify `tsc` plus existing core tests pass.

## 3. Patch entry and transparent dispatch

- [ ] 3.1 Create the join-across entry module that idempotently patches the resolver seam with the real runner and exposes global policy configuration, and verify double import is a no-op and cross-context `join()` executes after import.
- [ ] 3.2 Implement lazy transparent dispatch: cross-context `join()` returns a deferred `Queryable` capturing both pipelines and merged options, with strategy selection at first terminal, and verify mem+Knex and Knex+Knex pairs return the same rows as explicit `joinAcross` in both transfer directions.
- [ ] 3.3 Move Knex `__joinPushdownKind`/`__fetchByScalarKeys` behind the entry patch so the default provider bundle carries no pushdown, and verify the hooks are absent without the import and bound-key fetches work with it, within dialect limits.

## 4. Verification and docs

- [ ] 4.1 Add a bundle-size fixture asserting the default bundle contains no join-across runner markers while the entry bundle does (CUD-markers precedent), and verify the fixture passes.
- [ ] 4.2 Update `apps/docs-site` for transparent joins, policy layering, and the opt-in import, then run the test suite and Biome (`npx biome check .`) with zero errors and verify docs examples typecheck.
