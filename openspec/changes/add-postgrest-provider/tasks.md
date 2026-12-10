# Tasks

## 1. Package and deferred roots

- [ ] 1.1 Create private packages/postgrest with ESM/CJS/types exports, core dependency, and build/test configuration; verify workspace build and package import smoke tests.
- [ ] 1.2 Implement PostgrestProvider options, resource declarations, immutable roots, binding snapshots, empty, and read-only API boundaries; verify type tests exclude writable/transaction APIs and composition tests record zero fetches.
- [ ] 1.3 Document provider construction and injected transport/header ownership in the package README; verify the sample compiles.

## 2. HTTP compiler and query scope

- [ ] 2.1 Implement DbValue filter lowering, partial predicates, grammar escaping followed by URL encoding, and field-path validation; verify nested boolean, null, injection, and unsupported-expression tests.
- [ ] 2.2 Implement scalar/aliased field projections, ordering maps, and window normalization with rejection of unavailable subquery shapes; verify memory parity on supported inputs and zero-request rejection tests for filter/reorder after windows.
- [ ] 2.3 Implement credential-free toRequestPlan and unsupported-method catalog, including same-context joins and range/repeat; verify inspection makes no requests and all unsupported Queryable methods fail explicitly.
- [ ] 2.4 Document the initial operation/expression matrix and explicit local materialization in README and apps/docs-site; verify examples match compiler fixtures.

## 3. Pagination terminals and transport lifecycle

- [ ] 3.1 Implement range-aware page traversal, hidden unique tie-breakers, configured page budgets, and exhaustion/non-progress checks; verify server caps, missing headers, no keys, empty/416, skip/take, and more-than-one-page tests.
- [ ] 3.2 Implement exact count with window adjustment, bounded any/first/single/elementAt families, and row materializers; verify single across capped pages, empty defaults, take(0), and counts larger than the requested window.
- [ ] 3.3 Implement fresh execution headers, abort propagation, iterator return cleanup, and typed HTTP failures; verify token rotation, failed later pages, malformed responses, and authentication failures through OrDefault terminals.
- [ ] 3.4 Add README and apps/docs-site setup guidance for CORS headers, authorization, unique key declarations, cancellation, and non-snapshot pagination; run the documented requests against the test fixture.

## 4. Live integration and final verification

- [ ] 4.1 Add a reproducible PostgreSQL/PostgREST fixture pinned to a supported version, including quoted names, authorization roles, and low server row caps; run live parity, escaping, count, and pagination tests in its CI job.
- [ ] 4.2 Run the project test suite, typecheck, workspace build, and package-boundary checks; record failures and confirm existing providers retain behavior.
- [ ] 4.3 Run npx biome check . and verify updated apps/docs-site navigation, examples, and build; report unrelated baseline failures separately.
- [ ] 4.4 Run openspec validate add-postgrest-provider --strict and review every requirement against implementation/test evidence before marking tasks complete.
