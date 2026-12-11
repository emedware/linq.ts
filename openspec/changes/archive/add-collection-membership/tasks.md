# Tasks

## 1. Collection binding foundations

- [x] 1.1 Extend core binding input types and validation for scalar arrays and Sets; implement detached snapshots retaining receiver and element kinds while preserving scalar behavior and parser-free default/sync entry points; verify binding typechecks and snapshot unit tests pass.
- [x] 1.2 Update explicit-bind tests for valid collections and rejection of mixed kinds, holes, undefined elements, non-finite numbers, nested values, objects, and invalid keys; verify mutation isolation and descendant rebinding on mem/sync.

- [x] 1.3 Document collection binding inputs and snapshot semantics in apps/docs-site; verify examples against the binding tests.

## 2. Expression parsing and local evaluation

- [x] 2.1 Add collection predicate/DbValue representation, exports, scope handling, and boolean membership type inference without widening scalar DbAtom values; verify parser IR and type-inference tests.
- [x] 2.2 Normalize bound-array includes and bound-Set has with one argument; reject unsupported receivers, arities, and collection scalar contexts while preserving shadowing, bind hints, string predicates, and terminal contains; verify positive and rejection parser tests.
- [x] 2.3 Implement shared membership evaluation and IDB IR handling; preserve Sheets parse-validation and frozen-lambda evaluation with safe collection snapshots; verify IDB and Sheets explicit-bind tests.
- [x] 2.4 Add core/IDB/Sheets coverage for predicate and projection membership, duplicates, empty/null-only lists, negation, invalid forms, and mutation between executions.
- [x] 2.5 Extend lq expression-call vocabulary for includes/has, regenerate affected grammar/editor outputs using existing scripts, and test emitted binding chains with collection placeholders.

- [x] 2.6 Document includes/has syntax and unsupported forms in the expression guide; verify examples compile through the lq and CB paths.

## 3. Knex compilation and parity

- [x] 3.1 Lower membership to bound value-list IN with explicit null branches and constant false for empty lists; reuse scoped scalar lowering and boolean projection conversion; verify exact compiler SQL/bindings tests.
- [x] 3.2 Add compiler SQL/bindings tests for arrays/Sets, injection-shaped strings, empty/all-null/mixed-null lists, nested expressions, and qualified join columns.
- [x] 3.3 Add execution parity tests against mem for numbers, strings, booleans, nulls, duplicates, positive/negated predicates, and projected flags; assert one SQL statement and snapshot isolation.

- [x] 3.4 Document Knex null/negation behavior and driver parameter limits; verify examples against parity fixtures.

## 4. Final integration verification

- [x] 4.1 Review apps/docs-site and relevant package guides for consistency across bind-before-use examples, supported element types, snapshot/null semantics, exclusions, and list-size limits; verify pnpm check:docs passes.
- [x] 4.2 Run targeted membership/binding/provider/lq tests, then the project test suite (`pnpm test`) and typecheck (`pnpm typecheck`); fix regressions.
- [x] 4.3 Run Biome (`pnpm exec biome check .`) and project checks (`pnpm check`), including docs and generated grammar validation; resolve failures and record verification results.

## 5. Correct inline membership scope

- [x] 5.1 Translate inline scalar array `.includes(value)` into collection membership without explicit bindings; reject invalid literal elements and scalar collection contexts.
- [x] 5.2 Verify inline membership through callback and LQ paths on Knex, memory, sync, IndexedDB, and Sheets, including nulls, negation, projections, and SQL parameterization.
- [x] 5.3 Correct proposal, design, specs, and docs to make inline membership a primary supported form; run tests, typecheck, Biome, and project checks.
