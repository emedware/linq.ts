# Proposal

## Why

LQ validation is reported to consume substantial CPU. Inspection shows overlapping AST traversals, repeated template parsing, eager type rendering, and runtime-style stub validation on editor requests; measured optimization is needed before adding richer analysis.

## What Changes

- Establish reproducible cold/warm request benchmarks and separate native TypeScript cost from LQ overhead.
- Remove duplicate AST traversal, reuse the host's current TypeScript program/checker, and resolve interpolation nodes and members lazily.
- Reuse syntax analysis across unchanged requests and semantic analysis only within a matching document/tag/program generation.
- Replace editor stub execution with shared static validation while preserving accepted queries, diagnostic text, and original ranges.
- Bound cache retention, invalidate imported-type changes correctly, preserve native delegation, and prevent incomplete/failed work from poisoning reusable results.
- Keep whole-project rename indexing off ordinary diagnostics/hover/completion paths.
- Exclude workers, new language features, new scope support, background polling, and changes to runtime query behavior.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `lq-language-server`: bounded reusable analysis, dependency-aware freshness, non-executing editor validation, and measurable warm-request work reduction.

## Impact

- `apps/editors/src/index.ts`, `typecheck.ts`, and existing navigation/project-index consumers: request context, cache ownership, AST lookup, and shared analysis reuse.
- `packages/lq/src/plugin.ts` and shared parser/desugar validation helpers: expose static validation without constructing/executing query plans; preserve build-plugin behavior and diagnostic parity.
- Editor tests and benchmark tooling: operation counts, real TypeScript dependency edits, cache eviction/isolation, and before/after timing reports.
- Editor README and relevant `apps/docs-site` documentation describe performance guarantees and limitations without unmeasured speed claims.
- Coordinate with `lq-clause-scopes-structured-types` on analysis/type resolver boundaries and with `lq-editor-navigation-refactoring` on identity/index consumers. This optimization can land first and does not implement their new scopes or expand refactoring coverage.
