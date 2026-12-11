# Tasks

## 1. Original source ranges

- [x] 1.1 Add additive clause spans and placeholder offset mapping in shared LQ parsing/validation helpers; verify exact original slices with variable-length interpolations, repeated fragments, CRLF, and Unicode tests in `packages/lq/tests`.
- [x] 1.2 Preserve location provenance through receiver expansion and write-head merging, and attach optional structured locations to validation errors without changing messages; verify shorthand and source-driven-write errors map to the original token/clause and existing runtime-message parity tests pass.
- [x] 1.3 Return token/expression or clause ranges from `validateSourceWithRanges`, retaining template fallback only for unlocatable errors; verify malformed operators, structural clause errors, repeated occurrences, and fallback bounds, and document the range contract in the LQ README.

## 2. Shared editor scope and type analysis

- [x] 2.1 Extract per-template editor analysis from the existing read/write gates with visible bindings, interpolation exclusions, and lazy row/member type resolution; verify single-source reads, update/delete targets, source-driven write variables, and insert-source bindings with real TypeScript program tests and unknown-source fallback.
- [x] 2.2 Return real original spans from type diagnostics and remove whole-template overrides in the TS Server adapter; verify unknown-member squiggles cover only the property and comparison mismatches cover the comparison, retaining existing message assertions and selected write-field checks.
- [x] 2.3 Isolate failures per template and use current snapshots/programs without stale cross-request caches; verify one malformed template does not suppress a valid neighbor's feedback and unsaved edits move ranges and change inferred types.

## 3. Type hover

- [x] 3.1 Proxy `getQuickInfoAtPosition` with native method binding and argument forwarding, returning row/direct-member types and original token spans for supported DSL positions; verify `u: User`, `u.age: number`, and write-variable hovers using a real TS language service.
- [x] 3.2 Preserve native hover in interpolations and ordinary code and decline unsupported/deeper-chain contexts; verify configured tag precedence, no-program fallback, quoted literals, and unsupported read scopes. Update the editor README and relevant `apps/docs-site` content with hover examples and limits.

## 4. Member completion

- [x] 4.1 Add cursor-local member context recovery for `u.` and `u.na` without requiring a fully parsed expression; verify member lists and identifier-only replacement spans across supported read/write scopes, including both variables of source-driven writes.
- [x] 4.2 Proxy completion and completion-details hooks, preserving native binding/arguments and delegation inside interpolations or outside LQ-owned positions; verify member type details, unknown types, scope visibility, malformed input, and native completion regression cases. Update editor and docs-site documentation with completion examples and supported scope boundaries.

## 5. Packaging and final verification

- [x] 5.1 Regenerate the extension through `pnpm --filter @linq.ts/lq-editors emit:vscode`; extend packaged-plugin tests to verify precise ranges, hovers, completions, and native delegation from the shipped bundle; run editor tests and `pnpm check:grammars`.
- [x] 5.2 Verify the installed/F5 extension in TS, TSX, JS, and JSX with default/custom tags and unsaved edits; record observed token squiggles, hover types, member insertion, and preserved interpolation behavior.
- [x] 5.3 Run the project test suite, `pnpm typecheck`, `pnpm exec biome check .`, and `pnpm check`; verify docs-site coverage matches all new behavior and update any remaining affected pages before completion, recording unrelated pre-existing failures separately.

## Workflow follow-up

- Before archival, reconcile overlapping `lq-language-server` deltas with `lq-editor-syntax-server-analysis`, retaining its packaging requirements while preventing optional completion or whole-template ranges from overwriting this contract.
- Apply the project's review and archive requirements in a separate archive workflow.
