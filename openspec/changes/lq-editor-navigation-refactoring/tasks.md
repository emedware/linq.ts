# Tasks

## 1. Identity-aware editor analysis

- [ ] 1.1 Integrate the implemented `lq-editor-completion` analysis as a prerequisite and add binding IDs, declaration-backed property identities, and reference-role records; verify read/write bindings and exact original spans with focused analysis tests.
- [ ] 1.2 Resolve canonical property identities through imported aliases, generic instantiations, and inherited declarations; verify real multi-file TypeScript tests distinguish unrelated same-spelled fields and decline ambiguous property families.
- [ ] 1.3 Classify receiver shorthand, read output aliases, and statically resolved patch/insert target keys separately; verify reference-role tests and document the distinction in the editor README.

## 2. Definition navigation

- [ ] 2.1 Proxy both definition service methods for local variable declarations and TypeScript property declarations; verify cross-file property destinations and original bound spans in read and write fixtures.
- [ ] 2.2 Verify unchanged native delegation in interpolations and ordinary code, configured-tag precedence, unsaved edits, unknown sources, and unsupported scopes; document definition examples and boundaries in the editor README and `apps/docs-site`.

## 3. Spelling quick fixes

- [ ] 3.1 Add structured diagnostic kinds and reference metadata without changing existing diagnostic text; verify only matching current unknown-member/unknown-variable diagnostics trigger spelling actions, despite shared diagnostic code 60100.
- [ ] 3.2 Implement deterministic candidate ranking and selectable actions through `getCodeFixesAtPosition`; verify transposition typos, short/long name thresholds, ties, absent candidates, visible-binding filtering, and preservation of native actions with no fix-all IDs.
- [ ] 3.3 Apply generated TextChanges to fixtures and verify only the diagnosed reference changes, shorthand output names are preserved, and all offsets survive placeholders/repeated fragments/CRLF/Unicode; document quick-fix examples and excluded semantic repairs in editor and docs-site documentation.

## 4. Query-local rename

- [ ] 4.1 Proxy rename preparation and location discovery for local query bindings; verify declaration- and reference-initiated rename returns only bound uses in the selected template, including both variables of source-driven writes.
- [ ] 4.2 Implement role-preserving shorthand prefix/suffix edits and reject ambiguous/unsupported bindings; verify applying a preview leaves interpolation identifiers, object keys, literals, comments, other templates, and output names unchanged, including unresolved source types. Document local rename scope and client requirements.

## 5. Bidirectional project property rename

- [ ] 5.1 Build request-local project query indexing from current program files and host snapshots, retaining closed-file queries and excluding dependency/default-library query containers; verify a multi-file fixture includes unsaved and closed-file references and responds correctly after program/type changes.
- [ ] 5.2 Bridge LQ initiation to original native rename methods at canonical declarations, and augment TypeScript-initiated property rename with matching LQ locations; verify both origins return equivalent native/LQ edits, preserve native refusals/preferences, and avoid proxy recursion.
- [ ] 5.3 Add typed write target keys and receiver shorthand edits while preserving read aliases and native prefix/suffix edits; verify applied previews retain read output shape, update patch/insert keys, exclude unrelated property identities, and contain no duplicate/conflicting spans.
- [ ] 5.4 Preflight same-spelled candidate references and decline ambiguous, unsupported, stale, or failed analyses rather than returning partial property edits; verify clear preparation refusal reasons, cancellation/failure behavior, unsupported member chains, unknown write targets, and clients lacking needed shorthand edit support.
- [ ] 5.5 Document project boundaries, bidirectional property rename, preserved read aliases, write-key behavior, and refusal conditions in the editor README and `apps/docs-site`; verify examples against the multi-file edit-preview fixtures.

## 6. Packaging and final verification

- [ ] 6.1 Regenerate with `pnpm --filter @linq.ts/lq-editors emit:vscode` and extend packaged-plugin tests for definition, code fixes, local rename, and both property rename origins; run editor tests and `pnpm check:grammars`.
- [ ] 6.2 Verify installed/F5 extension commands in TS/TSX/JS/JSX with default/custom tags: navigate across files, select a spelling action, preview local rename, and preview property rename from both origins; record observed edits and native interpolation behavior.
- [ ] 6.3 Run the project test suite, `pnpm typecheck`, `pnpm exec biome check .`, and `pnpm check`; verify `apps/docs-site` covers every changed user-facing behavior and update remaining affected documentation before completion, recording unrelated pre-existing failures separately.

## Workflow follow-up

- Apply the project's review and archive requirements in a separate archive workflow after this change and its prerequisite are implemented.
