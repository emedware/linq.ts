# Tasks

## 1. Baseline and performance harness

- [ ] 1.1 Add real-TypeScript cold/warm diagnostic, hover, and completion workloads for no-query, multi-query, deeply nested interpolation, wide source types, writes, and malformed neighbors; verify native and wrapped runs produce equivalent native results and report LQ overhead separately.
- [ ] 1.2 Add test-injected phase counters for discovery, parsing, AST lookup, member enumeration/rendering, validation, and project indexing; verify normal plugin requests emit no logs or timing records by default.
- [ ] 1.3 Save a pre-change timing/operation baseline with fixture sizes, runtime/TS versions, machine details, warm-up, and median/p95 methodology; verify the benchmark command reproduces the report format and document its use in apps/editors/README.md.

## 2. AST and TypeScript work reuse

- [ ] 2.1 Replace overlapping child traversal with one semantic-child path and a fallback only when unavailable; verify instrumented node visits are bounded by AST size and real nested/property/generic interpolation lookups retain correct types.
- [ ] 2.2 Capture source, tag, program, source file, and checker once per LQ request and memoize interpolation-node/member lookups within it; verify repeated resolver calls do not repeat traversal/enumeration and native delegate invocation remains unchanged.
- [ ] 2.3 Separate member enumeration from lazy type rendering, retaining symbols for identity consumers; verify wide-type completion does not render all property types and hover/comparison results remain equivalent.
- [ ] 2.4 Document the request/resolver ownership and lazy rendering contracts for contributors; verify examples match the implemented interfaces and remain compatible with the structured-type proposal.

## 3. Bounded reusable analysis

- [ ] 3.1 Add the per-project syntax LRU with 64-entry and 8 MiB retained-source limits, latest file/tag versions, and no-template hits; verify unchanged discovery/parsing reuse, changed-offset remapping, eviction, and oversized-file request-local behavior.
- [ ] 3.2 Add current-program semantic generation ownership and bounded per-entry memoization; verify real imported-type, compiler-option, tag, unsaved-file, and program replacement tests invalidate stale members, diagnostics, and identities.
- [ ] 3.3 Add safe request-local semantic fallback for hosts without trustworthy generation identities; verify fake/mutable hosts cannot return stale results and two projects with identical file paths remain isolated.
- [ ] 3.4 Publish only completed stages and avoid caching unexpected failures/interruption; verify syntax errors remain reusable but transient checker failures and canceled requests retry successfully, and old generations lose strong cache references.
- [ ] 3.5 Route diagnostics, hover, completion, and existing navigation through shared parsed entries, preserving public result isolation; verify warm mixed requests perform zero repeat discovery/parsing/already-resolved member enumeration and ordinary requests build zero project rename indexes.
- [ ] 3.6 Document cache ownership, exact internal limits, freshness guarantees, and fallback behavior; verify documented rules correspond to lifecycle and invalidation tests.

## 4. Static validation without query execution

- [ ] 4.1 Extract shared static read expression/scope validation and reuse parsed clauses/source maps; verify acceptance and message parity against the old validator for single-source, join/group/continuation, and valid-but-uncompilable read cases.
- [ ] 4.2 Extract shared static write validation and migrate the editor validation entry off query-plan construction/execution; verify all CUD/source-driven write corpus cases and spies demonstrating no run/store/query-plan or user interpolation execution.
- [ ] 4.3 Preserve precise ranges and error isolation through the static path; verify repeated fragments, receiver shorthand, Unicode, CRLF, interpolations, malformed neighbors, and all existing diagnostic fixtures.
- [ ] 4.4 Verify shared extraction preserves build-plugin compile/validate behavior and runtime semantics using existing package tests; document the editor validation boundary and retain the previous path only as a parity-test oracle until coverage passes.

## 5. Final integration and evidence

- [ ] 5.1 Run the full project test suite and typecheck, editor build/packaging tests, grammar checks, and import/publish checks; verify current feedback, native delegation, definition/rename safety, and build-plugin behavior remain intact.
- [ ] 5.2 Rerun the same-environment baseline workloads and record before/after cold/warm latency, operation counts, eviction behavior, and heap observations across program replacements; verify warm work budgets pass and explain any remaining native-TypeScript-dominated costs.
- [ ] 5.3 Run Biome check and resolve change-related failures, recording independent pre-existing failures; verify no unrelated files were changed.
- [ ] 5.4 Update and check apps/docs-site and editor documentation for changed behavior/APIs and measured performance evidence; verify no unsupported speed claims or promises of new query scopes are introduced.
- [ ] 5.5 Validate the OpenSpec change and review all delta scenarios against implementation and benchmark artifacts; verify no optimization relies on stale semantic state, suppressed diagnostics, or production fallback to executing validation.
