# lq-sync fixture (workspace-excluded dogfood app)

Compiled sync `lq` over `@linq.ts/core/sync`, applied per
`packages/lq/skills/build/SKILL.md`: declares the fake-sync `lq` global and
bundles with rollup twice per entry (plain + minified) with deps inlined
(`nodeResolve` over `@linq.ts/*`) to benchmark compiled-sync size; tests
assert all bundles are self-contained, hold the expected numbers, and carry no
parser/desugar markers.

Three entries:

- `src/main.ts` (default): read-only `from`/`orderby`/`select` over a source
  `Set`. No CUD opt-in anywhere — the default bundle must carry no CUD
  machinery (asserted in `scripts/report-sizes.mjs` + `test/bundle.test.mjs`):
  `dist/bundle.js` is 39721 B raw (10732 B gzip), `dist/bundle.min.js`
  15706 B raw (4595 B gzip), down from 74214 / 18097 (33012 / 8403 min)
  pre-split. Ceilings live in `scripts/report-sizes.mjs` (raw + gzip) and
  `test/bundle.test.mjs` (raw) with ~10% headroom; `npm run sizes -- --check`
  fails on breach.
- `src/main-cud.ts` (`+mem-cud` variant): one `insert` of even numbers from a
  source `Set` into a target `Set` (scalar targets take scalar selects
  `select e`; object tables keep the object-literal rule `select { … }`),
  with the explicit `import '@linq.ts/core/mem-cud'` opt-in. Keeps the
  pre-split full-sync numbers: `dist/bundle-cud.js` 72824 B raw (18940 B
  gzip), `dist/bundle-cud.min.js` 28980 B raw (8015 B gzip); the
  markers-present assertion guards the `sideEffects: false` + bare-import
  retention.
- `src/main-cud-oops.ts` (no-opt-in verbs control): same even-number insert
  shape as `main-cud.ts` but written with native verbs (`from().where()`
  + `insert()`, no `lq` template — the compile plugin is a no-op here, that's
  the point) and WITHOUT the `mem-cud` import. `dist/bundle-cud-oops.js`
  42946 B raw (11358 B gzip), `dist/bundle-cud-oops.min.js` 17014 B raw
  (4839 B gzip); must carry no CUD machinery and must throw the opt-in error
  at execution (`test/bundle.test.mjs` asserts the throw).


Installs `@linq.ts/core` + `@linq.ts/lq` from packed tarballs, like an
external user — never through the `workspace:` protocol. Root
`pnpm-workspace.yaml` intentionally has no `fixtures/*` entry, and root
gates (`check:publish`, `check:imports`, `typecheck`) ignore this directory.
Its own `npm install` creates a fixture-local `node_modules` + lockfile.

## Setup (clean-machine)

```sh
# From the repo root: rebuild libs, repack tarballs, wipe node_modules,
# reinstall the fixture from the tarballs, verify build + bundles + tests.
sh fixtures/lq-sync/refresh.sh
```

Inside `fixtures/lq-sync` the same via npm: `npm run build` (typecheck),
`npm run bundle` (rollup plain + min), `npm run sizes` (bytes + gzip),
`npm test` (content + execution assertions).

`pnpm run bundle` from this dir also works: a fixture-local
`pnpm-workspace.yaml` (`packages: []` + version-pinned `file:./vendor/*.tgz`
overrides) stops pnpm walking up to the repo root workspace, where the
tarball-rewritten `@linq.ts/core: 0.1.0` dep would otherwise resolve from
the npm registry (never published) with `ERR_PNPM_FETCH_404`.
