# lq-sync fixture (workspace-excluded dogfood app)

Compiled sync `lq` over `@linq.ts/core/sync`, applied per
`packages/lq/skills/build/SKILL.md`: declares the fake-sync `lq` global and
bundles with rollup twice per entry (plain + minified) with deps inlined
(`nodeResolve` over `@linq.ts/*`) to benchmark compiled-sync size; tests
assert all bundles are self-contained, hold the expected numbers, and carry no
parser/desugar markers.

The current bundle matrix:

- `main.ts`: base filtering/projection over a Set; prints `3,4,5,6,7,8`.
- `main-order.ts`: ordering only; prints `1,2,3,4,5,6,7,8`.
- `main-insert.ts`: insert only; prints `2,4,6,8`.
- `main-combined.ts`: ordering, grouping, and insertion together.
- `main-mem.ts`: full memory plugin through native fluent calls.
- `main-cud.ts`: compiled insert with the full `mem` umbrella for comparison.
- `main-missing-read.ts` / `main-missing-write.ts`: missing-plugin diagnostics and no-mutation controls.

The compiler injects only required plugins in sync mode. Read-only compiled
modules use a lightweight read-root adapter: raw iterables do not pull in table
shells or write executors, while supplied queryables pass through unchanged.
Normal `@linq.ts/core/sync` roots and compiled writes retain table behavior.
Optional plugins include argument preparation and result construction; the base
query class retains small forwarding methods and one shared dispatch helper.

Measured minified sizes after this reduction (before collection bindings): base 10765 B (3632 B gzip),
ordering 12153 B (4044 B gzip), insert-only 21028 B (6543 B gzip), full-memory
compiled insert 36298 B (9862 B gzip). The base was 17132 B (5070 B gzip)
before the method and read-root changes. Size gates cover raw, minified, and
gzip output; implementation-absence checks guard feature isolation.

Collection binding support (`9ab8d6b`) adds shared array/Set validation,
snapshotting, and callback isolation. Current minified sizes are base 13213 B
(4169 B gzip), ordering 14601 B (4584 B gzip), insert-only 23486 B
(7054 B gzip), and full-memory compiled insert 38753 B (10363 B gzip).
Ceilings were rebased to these outputs with 3% headroom, rounded up to
100 raw bytes / 50 gzip bytes.

View observation (`add-view-listeners`) initially grew every bundle by ~3 kB
raw / ~1.9 kB minified because queryables resolved view metadata eagerly from
a shared module. Queryables now carry only a tiny lazy `view-link` (marker
symbols + raw source/operand references); `watch` owns metadata resolution
and `view-registry` owns committed-write signals, so read-only and
narrow-write ceilings did not move. Residual growth in carry/mem/cud comes
from lazy join/set/sequence operand composition and partial-write signaling;
those three families were rebased with the same 3% policy (carry min 21148 B,
mem min 34577 B, cud min 40057 B).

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
