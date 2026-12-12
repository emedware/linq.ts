# Tasks

## 1. Structured type foundation

- [ ] 1.1 Add host-neutral lazy type handles and member/element/union/nullability operations; verify schema-only tests for nested objects, unknowns, recursive types, and bounded traversal.
- [ ] 1.2 Implement request-local TypeScript type resolution retaining property declarations and generic/inherited members; verify real-program tests for nested, optional, union, collection, and recursive types.
- [ ] 1.3 Document resolver contracts, supported inference, cycle limits, and identity lifetimes in the editor developer documentation; verify examples match exported interfaces.

## 2. Clause-local scopes and inference

- [ ] 2.1 Build position-aware scopes with declaration-span binding IDs for initial/additional from and let clauses; verify dependent collection sources and declaration-before-use with resolver-only tests.
- [ ] 2.2 Implement ordinary joins, key-side environments, and group-join collection aliases; verify runtime acceptance fixtures and completion scopes before, inside, and after each join.
- [ ] 2.3 Implement select/group continuation scope resets, grouping key/element/aggregate types, and repeated continuations; verify old variables disappear and reused names acquire distinct identities.
- [ ] 2.4 Infer aliases, literals, object/receiver projections, and supported aggregate selector parameters; verify nested projections retain known fields when another field is unknown.
- [ ] 2.5 Model DefaultIfEmpty null extension and explicit defaults; verify group-join/left-join cases against existing runtime behavior and type fixtures.
- [ ] 2.6 Document the scope transition and inference support matrix in editor documentation; verify each supported row has an acceptance fixture.

## 3. Feedback and identity integration

- [ ] 3.1 Migrate diagnostics to clause-local structured types and nested property lookup, preserving write field checks and existing messages; verify exact-token and comparison ranges, unknown-source isolation, unions, CRLF, Unicode, repeated fragments, and receiver shorthand.
- [ ] 3.2 Extend completion and hover to nested paths and new scopes with incomplete-expression recovery; verify trailing dots, partial replacement spans, nullable displays, string/interpolation exclusions, and malformed declaration boundaries.
- [ ] 3.3 Adapt navigation, spelling fixes, and project indexing from the existing navigation/refactoring work to clause-local identities; verify repeated-name scopes, synthetic projection keys, unrelated nested same-spelled properties, and safe refusal of ambiguous targets.
- [ ] 3.4 Preserve native TypeScript delegation, tag precedence, unsaved snapshots, and per-template failure isolation; verify existing editor integration tests plus new multi-template regressions.
- [ ] 3.5 Update apps/editors/README.md and apps/docs-site/src/routes/editors/ts-plugin/+page.svelte with supported scopes and remaining limitations; verify examples match tested queries and do not claim playground UI or universal refactoring support.

## 4. Browser-compatible analysis boundary

- [ ] 4.1 Add the analysis package export and build entry, separating neutral parser helpers from build-plugin dependencies if required; verify a browser-target bundle imports no Node APIs, VSCode, TS Server, or TypeScript compiler.
- [ ] 4.2 Compare schema-only and TypeScript adapter results for equivalent nested, joined, grouped, and continuation queries; verify matching diagnostics, completions, hovers, scope visibility, and original offsets without evaluating interpolation code.
- [ ] 4.3 Document the analysis entry point and schema adapter usage for future playground consumers; verify the documented browser example builds without editor-host dependencies.

## 5. Final integration verification

- [ ] 5.1 Run the full project test suite and typecheck, plus editor build, packaged-extension tests, and grammar checks; verify current read/write feedback and navigation/refactoring remain correct.
- [ ] 5.2 Run Biome check and project import/publish boundary checks; resolve change-related failures and record any independently existing failures.
- [ ] 5.3 Run docs-site checks and audit apps/docs-site for all changed editor behavior/APIs; verify support documentation matches the final implementation and identifies playground UI/worker wiring as future work.
- [ ] 5.4 Validate the OpenSpec change and review the implementation against every delta scenario; verify no newly supported query shape silently abandons all semantic analysis.
