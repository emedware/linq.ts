# Proposal

## Why

The archived `lq-comprehension-dsl` change shipped the runtime tag, build plugin,
grammars, and LS scaffold (182 tests green), but the parity audit found real C#
gaps, leftover dynamic `import()` calls, and a packaging model that puts
editor-only products on npm. This change finishes all three so the next release
can claim versioned C# parity with a clean install story.

## What Changes

- Close P0 C# parity gaps with failing-first tests: post-`into` continuation
  clauses (`where`/`orderby`/`join` after `select … into g`), terminal-group
  rejection (`group … by …` with no `select`/`into` is illegal in C#), multi-`from`
  transparent identifiers (full `__pair.__outer` rewrite or spec'd shadowing),
  `join…into g` + `where` on the outer scope before `select`.
- Close P1 gaps or explicitly spec them as non-goals: `orderby` after
  `group`/`join`, subqueries in expressions, `let` in join/group keys, chained
  joins, `ascending` + 3-key orderby coverage.
- Remove all dynamic `import()` from shipped source (`packages/knex/src/index.ts`
  `stableKey`/`DirectQuerySource` lazy loads; check `packages/lq*/src` for the
  same pattern) via static imports or hoisted helpers; replace test-only dynamic
  imports (`lq-v1.test.ts`, `lq-plugin-grammars.test.ts` `node:fs`) with static
  imports where bundler-safe, keeping a documented allow-list only where a static
  import would create a cycle.
- Re-package: only `@linq.ts/lq` (runtime `.`, `./plugin`, `./grammars`) ships on
  npm. Move `@linq.ts/lq-ls` to `apps/editors` as `@linq.ts/lq-editors` (TS Server
  plugin + LSP wrapper + grammar emit + generated VSCode artifact, `"private":
  true`), distributed via editor channels (VS Marketplace / OpenVSX / direct
  download, Marketplace id `emedware.vscode-lq`) and never installed by `npm install` of
  the library. `core` and `lq` never depend on it (dependency arrows point inward
  only).
- Adopt the top-level layout rule: folder = distribution channel. Workspace globs
  become `packages/*` (npm libraries; non-private ones publish) + `apps/*`
  (non-npm products, always `"private": true`: the `lq` editor product under
  `apps/editors` plus future deployed apps consuming `@linq.ts/*` via
  `workspace:*`). Only non-private `packages/*` may publish to npm
  (CI-enforced).

## Capabilities

### New Capabilities

- `lq-parity-continuations`: `where`/`orderby`/`join` clauses after
  `select … into g` / `group … into g` operate on the continuation scope.
- `lq-parity-scope`: terminal-group rejection, multi-`from` transparent
  identifiers, join-into-where scoping, chained-join/`let`-in-keys resolution
  (implement or explicit non-goal per case).
- `lq-static-imports`: zero dynamic `import()` in shipped source; minimal
  documented test-only allow-list.
- `lq-packaging`: npm ships `@linq.ts/lq` only; `packages/lq-ls` moves to
  `apps/editors` as private `@linq.ts/lq-editors` via editor channels; workspace
  layout rule (folder = distribution channel): `packages/*` + `apps/*` (with the
  single editor product at `apps/editors`), publish fenced to non-private
  `packages/*` only.

### Modified Capabilities

- `lq-build-plugin`: compile emission covers continuation queries; fallback rules
  updated for newly-unsupported shapes.
- `lq-grammars`: generated VSCode artifact moves out of `packages/lq/generated`
  into the renamed editor package; `check:grammars` still guards staleness.
- `lq-language-server`: demoted to diagnostics parity until completion/hover ship,
  or completion/hover implemented — decided in this change, not deferred again.

## Impact

- `packages/lq/src` (desugar/parser/plugin), `packages/knex/src/index.ts`
  (static `stableKey` import), tests (static imports), workspace packaging
  (`packages/lq-ls` → `apps/editors` as `@linq.ts/lq-editors`,
  `generated/vscode-lq` relocation, `packages/*` + `apps/*` globs, publish fence,
  CI + docs updates).
- No `core` query-semantics changes; desugar-only.
