# Design

## Context

See proposal.md for motivation. The CPU report has not yet been profiled, so inspection findings are optimization candidates, not an attribution of the observed spike. `deepestNodeAt` recurses through both `forEachChild` and `getChildren`; real TS nodes expose overlapping children. Diagnostics call `validateSourceWithRanges` then scan templates again for type checks. `makeMemberResolver` repeatedly locates placeholder nodes and eagerly renders all member types. `validateBody` parses, analyzes structure, then calls `desugar(...).run()` against stubs. The native diagnostics delegate runs before LQ work and must be measured independently.

The main spec requires fresh unsaved state, native delegation, and diagnostic parity, but has no performance contract. This change adds that contract without replacing the scope requirements modified by `lq-clause-scopes-structured-types`. Existing navigation/refactoring code is in progress and must retain current safety behavior.

## Goals / Non-Goals

**Goals:** Eliminate repeated LQ work for stable inputs; bound memory; preserve semantic freshness and diagnostic parity; demonstrate work reduction with deterministic checks and timings.

**Non-Goals:** Lowering TypeScript's own diagnostic cost, new language support, alternate server processes, workers, background timers, automatic debouncing of synchronous TS service methods, or speed claims before measurement.

## Decisions

### Measure at request and phase boundaries

Create a benchmark harness over a real TypeScript language service with both native and wrapped runs. Capture LQ-only phase counts/times for discovery, parsing, static validation, node lookup, member enumeration/rendering, and identity indexing. Test hooks stay internal or test-injected; default plugin requests do not log source text or allocate timing records.

Workloads include no LQ, many templates, deeply nested interpolation expressions, wide row types, malformed neighboring templates, writes, repeated hover/completion/diagnostics, imported declaration edits, and explicit rename. Record cold and warmed medians/p95 with environment and fixture sizes. Save baseline results before edits; use operation counts as CI gates and timings as comparative evidence. Initial deterministic budgets: warm unchanged requests perform zero discovery/parsing or already-resolved member enumeration; one lookup visits no AST node more than once; ordinary interactive requests perform zero project index builds.

Alternative: fixed millisecond thresholds. Rejected because CI/host speed and native TS work vary. The benchmark must still show actual before/after timings; no performance completion claim follows from counters alone.

### One request context and two cache lifetimes

Capture source text/snapshot, resolved tag, and current host program once per request. Reuse its source file/checker; never create a second program or language service. Always call native delegates as before and cache only LQ-owned results.

Own caches per plugin/project instance. A syntax LRU uses canonical file identity, current text equality or verified script version, and resolved tag, storing discovered templates, marked-source maps, parsed clauses/fragments, and completed syntax diagnostics. Store only the latest retained version per file/tag. Unchanged no-template results are cacheable. Body-relative reusable results remain distinct from absolute document offsets; changed offsets invalidate file-level mapped results.

A semantic cache is scoped to the current program identity plus syntax entry. It stores interpolation nodes, element types/member results, completed analysis, and diagnostics. Replacing the program drops the previous semantic map and references. Program identity is reusable only when the host guarantees immutable generation identity; any exposed project/type-root generation joins the key. If a custom host cannot guarantee freshness, keep semantic reuse request-local. Tests must exercise real imported-type updates rather than assuming query text implies type stability. Compiler option/program changes invalidate semantics; tag changes invalidate selection and dependent results.

Initial internal limits: 64 syntax file/tag entries with an 8 MiB total retained source-text budget measured in UTF-16 bytes; oversize files are processed request-locally. At most 64 semantic entries in the current generation, referencing only retained syntax entries. Bound per-entry node/member memoization by actual retained query content and properties requested; do not retain full per-cursor responses for every position. Eviction removes dependent semantic entries. Clear caches on available disposal hooks; reachability is project-local when no hook exists. Return fresh public result containers where callers could mutate them.

Alternative: global source-hash caches and file-only semantic keys. Rejected for cross-project symbols, dependency edits, and unbounded old-program retention. Weak maps alone do not provide a deterministic capacity bound.

### Single-path AST lookup and lazy checker reuse

Use `forEachChild` when available; use `getChildren` only as a fallback, never both for one traversal. Descend only into containing spans and retain the deepest semantic node needed for the placeholder expression. Memoize lookup per placeholder/span and program. Resolve the interpolation expression from existing TS nodes; TS parses the surrounding file, while the LQ parser still owns template-body grammar.

Cache member names/symbols separately from display types. Render member types only for requested hover/details or comparisons; completion enumeration does not require rendering every property's type. Memoize successful and stable unknown lookups within a valid generation. Unexpected checker failures/interruption do not publish reusable incomplete entries. Structured type handles proposed in the scope change can later use this same resolver/cache boundary.

Alternative: copying all TS information into eager maps for each feature. Rejected for wide/recursive types and lost compiler memoization benefits.

### Shared parsed analysis and non-executing validation

Pass one parsed/mapped template analysis through syntax validation, type checking, hover/completion, and identity consumers rather than forcing each to rescan/reparse. Fragment ASTs can be reused by exact normalized fragment identity within that entry. Rename remains an explicit project-wide operation; reuse file facts where safe but retain request-current identity validation and taint/refusal behavior.

Extract static validation from parser/desugar expression construction and shared checks. It must validate clauses, identifier scope, expression grammar, and write structure without invoking `run`, constructing runtime stores/query plans, or evaluating interpolation expressions. Preserve diagnostics using the same message constructors and source-range mapping. Do not equate compilability with validity: some valid runtime queries lack a compile representation. Use the existing read/write acceptance corpus plus diagnostic fixtures to compare old and new paths, including joins/grouping/continuations at the syntax-validation level even though this change does not add their semantic member analysis.

Retain the old validator as a test oracle until parity passes. Do not introduce a production fallback to executing validation: incomplete parity is an unfinished implementation. Public build-plugin APIs remain compatible; any shared extraction must pass their regression tests. No runtime execution behavior changes are required.

### Failure and cancellation publication

Publish cache entries only after the stage completes. Expected syntax errors are completed diagnostic results and are reusable; unexpected exceptions and canceled operations are not negative cache hits. Use host cancellation where available at template/phase boundaries without swallowing cancellation into a permanent unknown result. Preserve the existing native behavior and per-template failure isolation when no cancellation API exists. No persistent background retry loop is introduced.

## Risks / Trade-offs

- Imported changes missed by cache keys → current-program generation and real multi-file update tests; disable cross-request semantic reuse for untrusted host identities.
- Static validation drifts from runtime → shared checks plus acceptance/error/range parity corpus; no compile-only shortcut or silent diagnostic suppression.
- Memory improvements hide stale symbols → strong ownership only for current semantic generation, bounded LRUs, retention/eviction tests and heap observations in benchmark runs.
- Fixing AST traversal changes chosen node → real TS nested-expression/generic/property-access tests, with synthetic node-visit counters for work bounds.
- Concurrent scope and navigation work changes consumers → migrate through shared request/analysis interfaces, retain current behavior, leave other changes' artifacts untouched.
- Native TypeScript dominates the report → separate baselines and document the measured limit of LQ improvements.

## Migration Plan

1. Capture baseline and add operation counters/regression fixtures.
2. Fix AST traversal and request-local memoization first, then introduce bounded syntax and generation-scoped semantic reuse.
3. Extract static validation with parity tests and migrate consumers to shared parsed entries.
4. Run full editor/build-plugin/packaging verification and publish measured benchmark results and documentation.

Rollback can remove the editor cache/optimized entry while retaining baseline tooling. No data migration or user configuration change is needed. The scope expansion can follow this optimization; if landed first, its structured type operations must use these cache ownership rules.
