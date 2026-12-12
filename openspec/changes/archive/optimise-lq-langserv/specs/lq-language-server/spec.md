# Spec Delta

## ADDED Requirements

### Requirement: Reusable unchanged editor analysis

Repeated diagnostics, hover, and completion requests for an unchanged document, resolved tag, and semantic environment SHALL reuse completed LQ analysis. Warm requests SHALL avoid repeating template discovery, clause parsing, and already-resolved source member enumeration. Native TypeScript requests SHALL retain their existing delegation behavior.

#### Scenario: Warm mixed requests
- **WHEN** diagnostics, hover, and completion are repeated for the same query without document, tag, or semantic changes
- **THEN** results remain equivalent to cold results and instrumentation records no repeat template discovery, clause parsing, or enumeration of already-resolved source members after warm-up.

#### Scenario: No query file
- **WHEN** repeated requests target an unchanged file without configured-tag templates
- **THEN** the service reuses the absence of LQ templates and performs no LQ type resolution or project-wide query indexing.

### Requirement: Dependency-aware analysis freshness

Reusable results SHALL reflect current unsaved text, resolved tag configuration, and the host's semantic environment. Changes to imported types SHALL invalidate dependent semantic results even when query text is unchanged. Projects SHALL NOT share cached symbols or results, and reuse SHALL be disabled where freshness cannot be established.

#### Scenario: Imported type edit
- **WHEN** an imported row type changes while its query file is unchanged
- **THEN** the next request reflects the new members, types, and property identities without stale diagnostics or suggestions.

#### Scenario: Unsaved text and tag change
- **WHEN** unsaved edits move a query or the resolved tag configuration changes
- **THEN** the next request uses current templates and original ranges and does not return cached results for the old text or tag.

#### Scenario: Project isolation
- **WHEN** two projects contain the same path and query text but different source types
- **THEN** each request uses its own project's types and declaration identities.

#### Scenario: Unknown semantic generation
- **WHEN** a host cannot establish a stable semantic environment identity
- **THEN** semantic analysis is recomputed safely while independently valid syntax reuse remains available.

### Requirement: Bounded reusable state

The service SHALL bound retained analysis by entry count and retained source size, release semantic references when replacing their generation, and avoid permanent caching of interrupted or failed computations. Eviction SHALL affect performance only, never correctness. No polling or background work SHALL be required to keep caches valid.

#### Scenario: Many versions and files
- **WHEN** requests exceed the configured internal cache capacity across files and document versions
- **THEN** retained state remains within documented limits and evicted files can be analyzed again with equivalent results.

#### Scenario: Interrupted or failed analysis
- **WHEN** analysis is interrupted or type resolution throws and a later request succeeds
- **THEN** the later request retries incomplete work and cannot reuse a poisoned or partial result.

### Requirement: Non-executing editor validation

Editor validation SHALL analyze query syntax and expressions without constructing or executing runtime query plans or evaluating user code. It SHALL preserve the existing validator's acceptance and runtime-compatible diagnostic text for statically checkable cases, including unsupported compilation shapes, and preserve original diagnostic range behavior.

#### Scenario: Validation parity
- **WHEN** the editor validates the read/write acceptance and diagnostic corpus, including valid queries not supported by compilation
- **THEN** acceptance, diagnostic messages, and original ranges match the established behavior without query-plan construction or execution.

#### Scenario: Side-effecting source expression
- **WHEN** a template contains interpolation expressions with observable side effects
- **THEN** validation reports syntax/type feedback without evaluating those expressions or invoking query execution.

### Requirement: Reproducible language-service performance evidence

The project SHALL provide repeatable cold/warm diagnostic, hover, and completion workloads with native TypeScript baseline and LQ overhead reported separately. Regression checks SHALL enforce operation-count budgets for unchanged requests and AST lookup, while timing reports SHALL state workload, environment, and cache state without machine-independent latency claims.

#### Scenario: AST lookup traversal budget
- **WHEN** interpolation-node lookup runs against an instrumented nested TypeScript AST
- **THEN** it does not recursively traverse the same subtree through overlapping child APIs and node visits remain bounded by the AST size for one lookup.

#### Scenario: Performance report
- **WHEN** the benchmark runs on no-query, multi-query, deeply nested expression, and wide-source-type fixtures
- **THEN** it reports cold/warm request latency, LQ operation counts, native baseline, cache behavior, and before/after results under the same environment.

#### Scenario: Interactive requests stay local
- **WHEN** ordinary diagnostics, hover, or completion run in a multi-file project
- **THEN** they do not build a whole-project query rename index; explicit rename retains its existing safety checks.
