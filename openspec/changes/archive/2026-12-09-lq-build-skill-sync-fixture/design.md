# Design

## Context

`lq` ships three entries (`.` runtime-neutral, `./plugin` node-only, `./grammars`; `packages/lq/package.json` exports) with the plugin supporting `validate-only` (default) vs `compile` and a `tag` option (`packages/lq/src/plugin.ts`: `lqPlugin({ mode, tag })`, `findLqTemplates`/`validateSource`/`compileSource`). The runtime entry must never import node-only code (import-boundary test). Read emission (`emitMethodCalls`) splices placeholder expressions verbatim into chained calls with no helper import — compiled *reads* are parser-free. Write emission (`emitWriteCall`) instead calls `constructLqWrite` from `./desugar`, which imports `acorn` + `./parser` — so compiled *writes* drag the parser into the bundle (the contradiction this change resolves). `core/sync` (`packages/core/src/sync.ts`) exposes writable `SyncMemTable` roots over `Entry[] | Set<Entry>` with sync verbs via `ATableBase` (`Async=false`). The in-flight `add-sync-lq` change adds a real sync `lq` flavor; this change must not fork or pre-empt it. `sheets-fe` (`fixtures/sheets-fe/refresh.sh` + `vendor/*.tgz` + `file:` deps, workspace-excluded) is the established fixture pattern to mirror. Docs-site agent skills live under `apps/docs-site/.agents/skills/` (npm-skills layout: `SKILL.md` + manifest) — the `lq` skill should follow the same shape so agents discover it the same way, while being authored/shipped with the `lq` package.

## Goals / Non-Goals

**Goals:** parser-free compiled writes with execution parity; one agent skill that gets plugin wiring + global declaration + fake-sync typing right from the doc alone; one fixture proving compiled sync `lq` insert ships parser-free with benchmarked bundles.

**Non-Goals:** grammar/parser changes; real sync-`lq` implementation (owned by `add-sync-lq`); new bundler plugin code; Knex/IDB/sheets coverage.

## Decisions

### Direct-verb write emission + runtime-neutral helper

Replace `emitWriteCall`'s `constructLqWrite({...})` emission with direct CUD-verb calls over single-evaluation `__vN` bindings: an `insert in ${t} from s in ${src} where <frag> select <frag>` compiles to an IIFE that evaluates each referenced placeholder once, filters/maps source rows inline (same fragment splicing as `emitMethodCalls`), and calls `target.insert(records)` on the table binding. `constructLqWrite` stays exported for runtime + unanalyzable-fallback paths. Any shared helper the emission needs lives in a new runtime-neutral module (no `acorn`/`parser`/`desugar` imports) covered by the import-boundary test, so compiled output imports nothing from `@linq.ts/lq` at all.

### Skill authored in `packages/lq`, surfaced like other agent skills

Author `packages/lq/skills/build/SKILL.md` (front-matter `name`/`description` like the swelte skills) and link/package it so it ships with the `lq` npm tarball (e.g. `files` inclusion + README pointer); mirror or re-export the discovery entry under `apps/docs-site/.agents/skills/` + manifest if that is the agent lookup path. Rationale: the doc versions with the plugin code it describes; docs-site stays a pointer, not a fork. Alternative (docs-site-only skill) rejected: drifts from `plugin.ts` options.

### Global-`lq` via `tag` option + ambient declaration, compile-first

Document `lqPlugin({ mode: 'compile', tag: 'lq' })` matching a `declare global { const lq: SyncLqTag }` ambient type plus either a dev-only `globalThis.lq` assignment (for non-compiled fallback paths) or compile-only usage with no runtime value at all; compiled emission references the method calls, not the tag value. Fake-sync typing: `type SyncLqTag = <Output>(strings: TemplateStringsArray, ...values: unknown[]) => SyncQueryable<Output> | SyncWriteCommand` over `core/sync` roots. Rationale: exercises only existing plugin options and existing `core/sync` surface.

### Fixture mirrors `sheets-fe`, bundles with rollup, asserts content

`fixtures/lq-sync/`: `refresh.sh` (build core [+ lq types], `pnpm pack` → `vendor/`, clean `npm install`, `npm run build`, `npm run bundle`, `npm test`), `package.json` with `file:./vendor/*.tgz` deps, one `src/main.ts` with the single `lq` insert (`insert in ${target} from e in ${source} where ...`), `rollup.config.mjs` with two outputs (plain + terser-minified) + a `scripts/report-sizes.mjs` (bytes + gzip), and a node test asserting bundle strings contain `2,4,6,8` and lack parser markers. Rollup picked (per request: famous, and the plugin is `unplugin`-based so rollup/vite share the path). Minification via `@rollup/plugin-terser`.

## Risks / Trade-offs

- Emitted direct-verb code duplicates guard semantics from `buildWriteSource`; parity tests (runtime vs compiled execution on all CUD shapes) are the backstop — extend `lq-compile.test.ts` coverage for every newly emitted shape.
- `add-sync-lq` landing changes the fake-sync story from typing trick to real entry: skill must version-note which to use (prefer real `lqSync` when available, fake typing otherwise) — fixture should be written to swap one import/type line.
- Dual bundles double fixture build time; acceptable (tiny app).
- Skill distribution via npm `files` needs publish-fence care (`lq-packaging` spec): skill markdown ships, no editor/node surplus leaks into runtime entry.

## Migration Plan

Additive except the emission swap (compiled-output shape changes for writes; runtime behavior unchanged). Land emission + tests first, then skill, then fixture. Docs-site LQ plugin page updated (`constructLqWrite` description → parser-free emission). If `add-sync-lq` lands first, fixture adopts the real sync entry behind the same global-declaration shape.
