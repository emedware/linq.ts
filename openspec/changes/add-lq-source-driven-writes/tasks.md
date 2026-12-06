# Tasks

## 0. Prerequisite

- [ ] 0.1 Land `add-delete-from-cud` (contract + direct pendant + mem/knex/idb execution) before lq delete lowering, and verify `deleteFrom`/`deleteFromGet` behave on all three providers.

## 1. Parser head continuation and join keys

- [ ] 1.1 Generalize the head-continuation merge so `update`/`delete` heads consume a following `from <var> in <src>` like insert does, and verify `update u in ${t} from s in ${src} on u.id equals s.id ...` lexes as one head while a second `from` still rejects with a clause-index diagnostic.
- [ ] 1.2 Split the merged head into target placeholder, source variable/placeholder, and the `on`/`equals` key pair with top-level depth/mask scanning, and verify unknown range variables in either key reject naming the variable plus both visible vars, and member spellings (`u.on`, `s.equals`) keep expression roles.
- [ ] 1.3 Reject non-pair join shapes on write heads (`join`, `group`, `orderby`, second `from`) with clause-index errors, and verify error strings match the spec scenarios for update and delete heads.

## 2. Desugar analysis, validation, and lowering

- [ ] 2.1 Extend `LqWriteAnalysis`/`WritePlanSpec` with `sourceVar`, `targetKey`, `sourceKey`, populate them provider-free in `parseWriteTemplate`/`analyzeWriteStructure`, and verify structural snapshots for update/delete heads including `wheres` order and terminal `select` (null for delete).
- [ ] 2.2 Validate `where`/`select`/key fragments against the two-var scope with placeholder inlining and receiver normalization, and verify unknown identifiers, bad key scopes, missing update `select`, and terminal `select` on delete all reject with clause-index diagnostics and no writes during construction.
- [ ] 2.3 Lower source-driven `update` to one `mergeFrom` with pair predicate, key-equality match, and `whenMatched` patch (no `whenNotMatched`), and verify matched targets change, unmatched rows on both sides are untouched, and affected count reflects matched rows.

- [ ] 2.4 Lower source-driven `delete` to one `deleteFrom` with the key match plus folded pair `where`, and verify only matched targets are removed, other rows are untouched, execution dispatches one command, and projection/match failure leaves the target untouched. Depends on `add-delete-from-cud` landing the command first.
- [ ] 2.5 Preserve preflight order (binding, then readability, then single source read, then dispatch) plus `writeOptions` forwarding and result modes, and verify `supportsReturning` preflight rejects `toArray` before mutation, predicate-free forms require `allowFullTable`, and `count`/`toArray` report affected/post-/pre-images per provider capability.

## 3. Shared constructor and build plugin

- [ ] 3.1 Extend `constructLqWrite`/`emitWriteCall` with the new fields keeping single-evaluation construction and deferred lambdas, and verify runtime and compiled construction each evaluate every referenced placeholder once with zero construction-time reads/writes.
- [ ] 3.2 Extend plugin validation/emission (`validateWriteBody`, `compileBody`) over the new analysis with stub target+source bindings and runtime fallback, and verify runtime/compile parity plus sourcemapped diagnostics for valid and invalid source-driven templates.

## 4. Editor, language server, and grammars

- [ ] 4.1 Bind target+source scope vars in editor type checking with pair-aware fragment checks and verbatim join-key diagnostics, and verify completion/hover for both range vars and unknown-member/selected-field feedback where types are known.
- [ ] 4.2 Update grammar fixtures and regenerate TextMate/Monarch/Tree-sitter/injection/VSCode artifacts for `from`/`on`/`equals` continuations on `update`/`delete` heads, and verify `pnpm check:grammars` passes with member/object-key spellings lexing as expressions.

## 5. Docs and integration verification

- [ ] 5.1 Extend docs-site `/lq/writes` with the table-to-table update/delete story (snippets + `/lib/snippets.ts` entries), and verify highlighted examples run as written and document one-read/one-command plus the `allowFullTable` rule.
- [ ] 5.2 Run `pnpm typecheck`, focused LQ/CUD suites across memory, Knex, and IndexedDB, plus package builds and import/publish checks, and verify single-target writes parse/lower byte-identically and all existing query-source contracts stay compatible.
- [ ] 5.3 Run `openspec validate add-lq-source-driven-writes --strict` and reconcile every scenario (grammar, scope error, table-to-table update/delete, failure-atomicity, full-table guard) before marking implementation complete.
