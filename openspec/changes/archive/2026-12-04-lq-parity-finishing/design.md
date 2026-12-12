# Design

## Context

See proposal.md (Why). Archived `2026-12-04-lq-comprehension-dsl` shipped
`packages/lq` (parser/desugar/plugin/grammars, 182 tests green) and the
`packages/lq-ls` scaffold. Its parity audit (reported at archive time) listed
the P0/P1 C# gaps, the `import()` sites (`packages/knex/src/index.ts`
`stableKey`/`DirectQuerySource` lazy loads; test-only `await import` in
`lq-v1.test.ts`/`lq-plugin-grammars.test.ts`), and the npm-vs-editor packaging
correction — all decided here.

## Goals / Non-Goals

**Goals:** Continuation-clause support, scope-resolution decisions with tests,
zero shipped `import()`, npm/editor packaging split with the LS rename.

**Non-Goals:** New query semantics in `core`; full multi-var transparent
identifiers if the audit's shadowing option is chosen (then it becomes a tested
error, not silent mis-compile); Tree-sitter beyond scaffolding.

## Decisions

1. **Continuation scope threading.** `select … into g` / `group … into g` reset
   `scope=[g]` today but later `where`/`orderby`/`join` were never tested against
   it. Thread the same op pipeline (ident check → lambda → provider call) over
   the continuation scope; `analyzeStructure`/`emitMethodCalls` gain the same
   paths so compile covers continuations. Alternative (restrict continuations to
   terminal `select`) rejected: C# allows querying continuations.
2. **Terminal groups rejected.** Non-`into` `group` currently marks
   `selectSeen=true` (terminal group, illegal in C#). Reject explicitly naming
   the missing terminal `select` — fail fast beats inventing semantics.
3. **Multi-`from`: implement `__pair.__outer` rewrite, else spec shadowing.**
   Failing-first test `select { c: c.name, t: o.total }` decides. Full rewrite:
   post-carry fragments address `__pair.__outer.*` / `__pair.<inner>.*` before
   lambda construction (replacing the `rewriteFragment` identity for `__pair`).
   If Knex shape forbids it, keep Array-only + explicit shadowing error — one
   tested behavior either way.
4. **`join…into g` + `where` stays outer-scoped.** Already the code's behavior
   (scope unchanged until select-fusion); add the pinning test rather than code.
5. **Non-goals as tested errors.** Subqueries, chained joins, `let`-in-keys,
   post-group/post-join `orderby`, `select`-before-`group`: each gets an explicit
   unsupported error + method-syntax pointer + test, following the existing
   `materialize with toArray() first` style. `ascending`/3-key coverage added
   alongside (cheap, same files).
6. **Static imports via hoisting.** `stableKey` → top-level static import from
   `@linq.ts/core/provide`; `DirectQuerySource` → static type import + runtime
   check through an already-imported symbol (no cycle: `knex` already depends on
   `core`). Test files: replace `await import('../src/parser')` with static
   imports; `node:fs` boundary test keeps a static `node:fs` import (bundler-safe
   in tests; never shipped). CI grep gate on `packages/*/src`.
7. **Move, don't fork (`packages/lq-ls` → `apps/editors`).** New identity
   `@linq.ts/lq-editors`, `"private": true`, Marketplace id `emedware.vscode-lq`: move LS
   sources, grammar emit script, and `generated/vscode-lq` there; `packages/lq`
   keeps `grammars.ts` builders (still the single source) but no generated
   artifacts. `core`/`lq` never depend on it; it depends on `lq/parser` only.
   Workspace globs become `packages/*` + `apps/*`
   (`pnpm-workspace.yaml` + root `workspaces`): the single editor product lives
   at `apps/editors`, future deployed apps beside it. Only non-private
   `packages/*` may publish to npm — everything under `apps/*` must be
   `"private": true` (CI publish-fence check). Docs + CI
   (`check:grammars`, publish workflows) updated in the same tasks.
8. **LS scope decided here.** Either implement completion/hover for single-`from`
   (type of `in ${src}` via TS program, propagate through fragments) or demote
   the spec to diagnostics parity with a named follow-up — no third silent state.

## Risks / Trade-offs

- [Risk] `__pair` rewrite changes Knex SQL shape for carried queries → gate
  multi-`from` to Array if needed; Knex keeps its explicit `selectMany` error.
- [Risk] Static `stableKey` import creates cycle `knex→core` → already a declared
  dep; verify with build, not reasoning.
- [Risk] Rename churns imports/docs → single rename task with grep-verified
  completion; old name removed, not aliased.

## Migration Plan

Additive except the rename: desugar-only changes, `core` untouched. Rollback =
revert desugar + restore package names. Editor artifact consumers switch to the
new package name + editor-channel install in the same release notes.
