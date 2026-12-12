# Proposal

## Why

Editor analysis currently abandons joins, grouping, and multiple-source queries, while flat member maps cannot resolve nested properties. Clause-local scopes and structured types will let diagnostics, completion, and hover describe these supported language constructs accurately and provide a shared foundation for the browser playground.

## What Changes

- Track bindings and their types at each clause and expression position, including additional sources, joins, group joins, let bindings, grouping, and select/group continuations.
- Preserve nested property, collection element, grouping key, projection, union, and nullable type information instead of reducing types to display strings.
- Extend diagnostics, member completion, and hover to the newly modeled scopes and direct nested property paths, including incomplete member expressions.
- Retain stable binding and property identities so existing navigation/refactoring cannot confuse reused names, projected fields, or nested properties.
- Provide a browser-compatible analysis entry point with a host-supplied type resolver; keep TypeScript compiler objects inside the TypeScript adapter.
- Keep unknown-type fallback local to the unresolved expression or binding, retaining useful feedback elsewhere.
- Exclude playground UI/worker wiring, new query syntax, arbitrary JavaScript type inference, dynamic computed access, control-flow narrowing, and new refactoring features.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `lq-language-server`: clause-sensitive scope and structured type propagation for diagnostics, completion, and hover, with identity-safe integration and a host-independent analysis boundary.

## Impact

- `apps/editors/src/typecheck.ts`, `index.ts`, and a shared analysis module/entry point: replace the single-source gate and flat type resolver while preserving current write behavior.
- `apps/editors/src/navigation.ts` and `projectIndex.ts`: adapt existing identity consumers to clause-local bindings; coordinate with the in-progress `lq-editor-navigation-refactoring` change without changing its artifacts.
- Reuse parser spans and runtime/desugar scope semantics from `packages/lq`; no runtime query behavior or tag return signature changes.
- Add real TypeScript program tests, resolver-only analysis tests, parser/runtime parity cases, packaging checks, and editor/docs-site support documentation. No additional language-server process or TypeScript runtime dependency for browser consumers.
