# lq-sync fixture (workspace-excluded dogfood app)

Compiled sync `lq` over `@linq.ts/core/sync`, applied per
`packages/lq/skills/build/SKILL.md`: declares the fake-sync `lq` global,
runs one `lq` command inserting even numbers from one source `Set` into a
target `Set` (object rows `{ n }`, since scalar `select e` is rejected for
writes — same rule as the runtime tag), and displays the result. Bundled
with rollup twice (plain + minified) with deps inlined (`nodeResolve` over
`@linq.ts/*`) to benchmark compiled-sync size; tests assert both bundles
are self-contained, hold the expected numbers, and carry no
parser/desugar markers.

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
