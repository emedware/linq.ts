# Tasks

## 1. Parity continuations (lq-parity-continuations)

- [x] 1.1 Add failing-first tests for `where`/`orderby`/`join` after
  `select … into g` and `group … into g`, then thread continuation scope through
  desugar + `analyzeStructure`/`emitMethodCalls`, and verify parity tests pass on
  both providers plus compile≡runtime for continuations.

## 2. Parity scope (lq-parity-scope)

- [x] 2.1 Reject terminal `group … by …` without `select`/`into` with an explicit
  missing-terminal error and verify the new test.
- [x] 2.2 Add failing-first multi-`from` transparency test
  (`select { c: c.name, t: o.total }`); implement `__pair.__outer` rewrite or spec
  + test single-var shadowing, and verify one tested behavior.
- [x] 2.3 Pin `join…into g` + outer `where` before `select` with a test and verify
  it passes unchanged.
- [x] 2.4 Add explicit non-goal errors + tests (subqueries, chained joins,
  `let`-in-keys, post-group/post-join `orderby`, `select`-before-`group`) plus
  `ascending`/3-key orderby coverage, and verify the suite is green.

## 3. Static imports (lq-static-imports)

- [x] 3.1 Replace dynamic `import()` in `packages/knex/src/index.ts`
  (`stableKey`, `DirectQuerySource`) with static imports and verify build +
  Knex suite pass with no cycle.
- [x] 3.2 Replace test-only dynamic imports with static imports (allow-list only
  with cycle justification) and add a CI grep gate failing on `import(` in
  `packages/*/src`, and verify it runs green.

## 4. Packaging split (lq-packaging)

- [x] 4.1 Move `packages/lq-ls` to `apps/editors` as private `@linq.ts/lq-editors`
  (Marketplace id `emedware.vscode-lq`): move LS sources + grammar emit +
  `generated/vscode-lq` out of `packages/lq`, keep builders in `lq`, and verify
  `pnpm build` + `check:grammars` pass with no `core`/`lq` dependency on the
  editor package.
- [x] 4.2 Adopt the folder-equals-channel layout: workspace globs `packages/*` +
  `apps/*` (`pnpm-workspace.yaml` + root `workspaces`), publish fenced to
  non-private `packages/*` only via a CI check, and verify a clean-library
  install pulls no editor files and `pnpm -r build` covers both trees.
- [x] 4.3 Update docs/CI/publish config (npm ships `@linq.ts/lq` only; editor
  product via editor channels, version-stamped; `apps/*` convention documented
  with the editor as its first resident) and verify the publish workflow refuses
  non-private packages outside `packages/*`.

## 5. LS scope decision (lq-language-server, lq-build-plugin, lq-grammars)

- [x] 5.1 Implement single-`from` completion/hover or demote the LS spec to
  diagnostics parity with a named follow-up; extend compile emission to
  continuations; verify the decided behavior with tests.
