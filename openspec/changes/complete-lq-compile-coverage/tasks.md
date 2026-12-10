# Tasks

## 1. Shared acceptance and structural plan

- [ ] 1.1 Add a shared valid/invalid template corpus from existing runtime and compiler regressions, recording provider-specific execution limits separately; verify current shared language acceptance is pinned before refactoring and document the continuation-spec discrepancy in test guidance.
- [ ] 1.2 Extract normalized validated structural information for scope/source/continuation operations from existing parser/desugar paths; verify validation diagnostics and the existing valid/invalid corpus remain unchanged.
- [ ] 1.3 Make analysis/emission consume the validated plan and remove stub re-execution as a separate compiler acceptance gate; verify builds neither evaluate placeholder expressions nor reject valid templates due to stub contents.
- [ ] 1.4 Review every generic analyzer null/reject path and compiler catch against shared validation, adding a regression per distinct valid shape; verify none remains an intentional compiler-only unsupported case and update source comments accordingly.

## 2. Live scopes through member-from

- [ ] 2.1 Lower member-from with a transparent carrier when an outer variable stays live, using AST-safe scope rewrites; verify fixed outputs for outer/inner projection and predicates in async and sync memory execution.
- [ ] 2.2 Extend carrier mapping through accepted nested member-from, let, projection and group combinations; verify collisions, shadowed lambda arguments, property names, strings and placeholder identifiers remain correct.
- [ ] 2.3 Preserve empty/null-member behavior, deferred iteration and existing provider failures without injected materialization; verify side-effect counters, runtime parity and explicit Knex member-from execution limits.
- [ ] 2.4 Update docs-site multi-source examples and compiler coverage guidance for carried variables; verify examples typecheck and execute with documented imports.

## 3. Continuation joins and remaining accepted shapes

- [ ] 3.1 Lower scalar select-into join keys using the validated continuation mapping while retaining identity/object fast paths; replace compiler-error assertions with runtime/compiled memory and SQLite result/SQL tests.
- [ ] 3.2 Lower left joins after identity/object/scalar select-into with fused result/default handling; verify matches, unmatched rows, duplicates, explicit defaults and chained continuations against runtime outcomes or existing provider errors.
- [ ] 3.3 Complete emission for every other accepted corpus shape, including accepted ordering and group predicates; verify no change to language-invalid ordering/group-join diagnostics and no manual toArray workaround is required.
- [ ] 3.4 Verify SQLite binding, derived-column addressing and statement budgets for supported joins, and update docs-site continuation examples; confirm no implicit client fallback or additional materialization queries.

## 4. Whole-transform and packaged regressions

- [ ] 4.1 Run the complete language-valid corpus through lqPlugin.transform in async and sync flavors, including configured tags, generic tags and multiple templates; verify AST inspection finds no surviving recognized template tag and language-invalid cases fail identically in both modes.
- [ ] 4.2 Add bounded accepted-clause combination regressions around scopes, continuations and placeholders; verify fixed expected outputs in addition to pairwise runtime/compiled equality.
- [ ] 4.3 Add original-order/single-evaluation, deferred write guards, data-dependent error and sourcemap assertions for new lowerings; verify compile-time counters remain zero and runtime snapshots/count/rows behavior remains unchanged.
- [ ] 4.4 Extend sync feature metadata/injection checks for generated carrier/join operations and add packed lq-sync entries for former-gap shapes; verify parser-free execution, narrow feature imports and existing bundle-size gates.

## 5. Consumer documentation and skill

- [ ] 5.1 Correct packages/lq/skills/build/SKILL.md and README to describe full language coverage, compile-only ambient globals and explicit validate-only runtime use; verify skill examples build without globalThis.lq fallback or runtime parser imports.
- [ ] 5.2 Update apps/docs-site plugin/syntax snippets and relevant compiler comments, removing stale compiler-only rejection and silent-fallback claims; verify rendered snippets match executable regressions and keep runtime provider/data limits explicit.

## 6. Final integration verification

- [ ] 6.1 Run compiler/plugin/Knex suites, pnpm test, pnpm typecheck and pnpm check; verify all old invalid-language diagnostics and new acceptance/output checks pass.
- [ ] 6.2 Run sh fixtures/lq-sync/refresh.sh and npx biome check .; verify clean-tarball bundles preserve size/isolation and no formatting failures remain.
- [ ] 6.3 Review and update apps/docs-site for every delivered behavior and command, run its check/build, and run release/parity commands if integrated; verify no stale fallback instructions or former compiler-only restrictions remain in current consumer guidance.

