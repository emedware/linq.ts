# Proposal

## Why

`lq` templates are runtime-first: consumers import `@linq.ts/lq` and ship the parser/desugar to the browser. The build plugin (`lq-build-plugin`) can validate and compile templates away, but there is no agent-consumable doc explaining *where* to wire the plugin per bundler, nor that the tag can be declared as a global instead of imported — the two facts needed to declare a fake sync `lq` surface over `@linq.ts/core/sync` and ship a fully compiled, parser-free bundle. A tarball-installed fixture proving that shape (like `sheets-fe`) is missing, so bundle-size claims for compiled sync `lq` are unverified.

## What Changes

- **Product work (expanded scope):** make compiled writes parser-free. Today the plugin's write emission calls `constructLqWrite` from `@linq.ts/lq`, which lives in `desugar.ts` and pulls `acorn`/parser code into the bundle — so only compiled *reads* ship parser-free. This change extracts a parser-free write path: a new runtime-neutral helper module (no `acorn`/parser imports, covered by the import-boundary test) plus plugin emission that lowers analyzable write templates to direct CUD-verb calls with inlined lambdas (same fragment splicing as `emitMethodCalls`), preserving single-evaluation of placeholder expressions. `constructLqWrite` stays for runtime + fallback paths, but compiled output no longer imports it.
- Ship an agent skill with `@linq.ts/lq` (e.g. `packages/lq/skills/build/SKILL.md`, packaged/distributed with the library) documenting:
  - where/how to add the `lqPlugin` per bundler (vite/rollup/esbuild + `validate-only` vs `compile` modes, `tag` option);
  - that a global `lq` can be declared (`declare global { const lq: ... }` / `globalThis.lq`) instead of importing `@linq.ts/lq`, so compiled output needs no runtime import;
  - the fake-sync pattern: type the global as the sync instantiation (`SyncQueryable`-returning tag) and back it at build time with compiled method calls over `@linq.ts/core/sync` roots;
  - that compiled writes are parser-free via direct verb emission (no `constructLqWrite` import), with the fallback conditions.
- Add a workspace-excluded fixture (e.g. `fixtures/lq-sync/`) that uses the skill: declares the fake sync `lq` global, runs one `lq` command inserting even numbers from one `Set` into another `Set` via `@linq.ts/core/sync`, and renders the result.
- Fixture installs `core` (+ `lq` types) from packed tarballs via a `refresh.sh` mirroring `sheets-fe`, then bundles with rollup twice (plain + minified) to benchmark compiled-sync bundle size, and asserts the bundle/output contains the expected numbers and no parser/desugar/`constructLqWrite`/`acorn` markers.

## Capabilities

### New Capabilities

- `lq-build-skill`: agent skill documenting plugin wiring, global-`lq` declaration, and the fake-sync interface pattern over `core/sync`.
- `compiled-sync-fixture`: workspace-excluded, tarball-installed fixture exercising one compiled sync `lq` insert Set→Set, with dual (plain/minified) rollup bundles, size report, and content assertions.

### Modified Capabilities

- `lq-build-plugin`: compiled write emission changes from `constructLqWrite` calls to parser-free direct CUD-verb emission; reads unchanged; runtime/fallback paths unchanged.

## Impact

- `packages/lq/` — parser-free compiled-write path (new runtime-neutral helper module + plugin emission change; `constructLqWrite` stays for runtime/fallback); new `skills/build/SKILL.md` (+ packaging so it ships with the npm tarball); README link; import-boundary test extended to the new module.
- `fixtures/lq-sync/` — new fixture (`refresh.sh`, `package.json`, `rollup.config`, sources, tests); workspace-excluded like `sheets-fe`, ignored by `check:publish`/`check:imports`/`typecheck` gates.
- `apps/docs-site` — link the skill from LQ build/plugin pages; update the plugin page's write-emission description (`constructLqWrite` → parser-free emission).
- Depends on `add-sync-lq` (sync `lq` flavor); if that lands first the fixture uses the real sync entry, otherwise the skill's fake-sync typing pattern stands in.
