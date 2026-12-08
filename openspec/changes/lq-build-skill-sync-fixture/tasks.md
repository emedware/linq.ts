# Tasks

## 1. Parser-free write emission

- [x] 1.1 Replace `emitWriteCall`'s `constructLqWrite` emission with direct CUD-verb emission (IIFE over single-evaluation bindings, inline filter/map splicing); fallback to runtime tag for unsupported shapes.
- [x] 1.2 Add/extend `lq-compile.test.ts` parity tests: compiled vs runtime execution on every newly emitted write shape (incl. insert-from-Set).
- [x] 1.3 Extend the import-boundary test: new runtime-neutral helper (if any) imports no `acorn`/`parser`/`desugar`.
- [x] 1.4 Fix phantom-template scan: `findLqTemplates` ignores tag mentions in prose/comments (botched-template regression test).
- [x] 1.5 Fix write diagnostics: scalar-select reports the object-literal rule on its own clause (never the generic head error).

## 2. Skill content

- [x] 2.1 Write `packages/lq/skills/build/SKILL.md` (front-matter + plugin wiring for vite/rollup/esbuild, `validate-only` vs `compile`, `tag` option, clause-index diagnostics parity).
- [x] 2.2 Document the global-`lq` declaration (`declare global` + `globalThis.lq` dev fallback vs compile-only with no runtime value) and the no-`@linq.ts/lq`-import invariant.
- [x] 2.3 Document the fake-sync interface pattern over `@linq.ts/core/sync` (`SyncQueryable` typing, sync insert Set→Set example), with a version-note for the real `add-sync-lq` entry when it lands; document that compiled writes are parser-free via direct-verb emission (no `constructLqWrite` import).
- [x] 2.4 Wire packaging: skill ships in the `lq` npm tarball (`files`), README links it, publish-fence/import-boundary gates still pass.

## 3. Fixture

- [x] 3.1 Scaffold `fixtures/lq-sync/` (`package.json` with `file:./vendor/*.tgz` deps, `refresh.sh` mirroring `sheets-fe`, workspace-excluded, root gates ignore it).
- [x] 3.2 Implement the app per the skill: fake sync global declaration + one `lq` insert of even numbers source-`Set` → target-`Set` via `core/sync`, displaying the result.
- [x] 3.3 Add `rollup.config.mjs` (plain + terser-minified outputs) + size-report script (bytes + gzip each).
- [x] 3.4 Add content tests: both bundles contain the expected numbers (`2,4,6,8`) and no parser/desugar/`constructLqWrite`/`acorn` markers.

## 4. Verification

- [x] 4.1 Run `sh fixtures/lq-sync/refresh.sh` clean-machine style; verify no `workspace:` protocol and no workspace-glob diff.
- [x] 4.2 Run the test suite and Biome check (`npx biome check .`).
- [x] 4.3 Update `apps/docs-site` LQ build/plugin pages to link the skill and the compiled-sync fixture result (incl. `constructLqWrite` → parser-free emission update).
