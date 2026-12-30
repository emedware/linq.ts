# consumer-smoke

Packed-tarball consumer fixture for `@linq.ts/core`, `@linq.ts/lq`, and `@linq.ts/knex`.
Workspace-excluded: installs from `./vendor/*.tgz` via npm, never from
workspace sources or the registry.

> Ceilings were rebased after `9ab8d6b` (`add-collection-membership`):
> shared bind validation, array/Set snapshots, and callback isolation add
> ~2.45 kB minified even to base reads. All stages below pass standalone
> (see per-stage commands).

## Prerequisites

- Node 20+ with `npm` on PATH (fixture installs via `npm install`).
- Repo dependencies installed (`pnpm install` at the repo root).
- Build tooling for the plugin check: `esbuild` + `unplugin` +
  `magic-string` (fixture devDependencies).

## Refresh

Run from the repo root:

```sh
sh fixtures/consumer-smoke/refresh.sh
```

What it does:

1. Build core, lq, and knex with pnpm.
2. `pnpm pack` all three packages into `fixtures/consumer-smoke/vendor/`.
3. Clean `npm install` in the fixture (removes `node_modules` first).
4. `npm run check` — every stage below.

To refresh from a clean fixture directory (e.g. after `rm -rf node_modules`):

```sh
cd fixtures/consumer-smoke
rm -rf node_modules package-lock.json
npm install
npm run check
```

## Resolution modes

| Consumer | tsconfig | Covers |
|---|---|---|
| `types/nodenext-esm` | `module/moduleResolution: NodeNext`, `type: module` | ESM entry + `lq` runtime types |
| `types/nodenext-cjs` | `module/moduleResolution: NodeNext`, `type: commonjs` | CJS entry + sync shapes |
| `types/bundler` | `module: ESNext`, `moduleResolution: Bundler` | narrow feature imports, `provide`, plugin, grammars, emit types |

All three set `skipLibCheck: false` and use no `paths` mappings, so
declaration errors in packed `.d.ts` files fail the check.

## Checks (`npm run check`)

1. `check:resolution` — every local `@linq.ts/*` resolves to a real path
   inside the fixture (fails on workspace-source or registry leakage).
2. `check:exports` — every declared `exports` condition (`import` +
   `require`) loads; side-effect feature modules load in isolated child
   processes. Missing packed targets fail by subpath name.
3. `check:types` — all three representative consumers typecheck.
4. `check:examples` — core quickstart + runtime lq + bundler-compiled lq
   produce fixed expected output.
5. `check:minimal` — runtime `lq` succeeds without optional plugin peers.
6. `check:plugin` — real `lqPlugin({ mode: 'compile' })` bundler
   compilation succeeds with documented peers.
7. `check:dual-path` — collection-recipes + data-store-queries skill checks
   plus `apps/docs-site` `check:docs` against packed tarballs. It also runs
   `fixtures/lq-sync/refresh.sh` to install fresh Core and LQ tarballs,
   build the sync bundles, check size limits and run the fixture tests.

Each stage exits nonzero on failure; `refresh.sh` (`set -eu`) stops at the
first failing stage.

The check also executes the introductory root/core/lq/knex README snippets
against installed tarballs (`check:readmes`) and verifies SQL parameter binding,
writes, transaction commit, and rollback through the packed `KnexStore`
(`check:knex`). All three declaration-resolution modes include the SQL provider.
