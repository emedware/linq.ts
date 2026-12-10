# Modular memory plugins — baseline (task 1.1)

Captured 2026-12-10. Repo: linq.ts @ 35b1986
(`lq-compile-where-after-group-support`).

Commands: `pnpm --filter @linq.ts/core build`,
`pnpm --filter @linq.ts/lq build`,
`cd fixtures/lq-sync && node scripts/report-sizes.mjs`,
`pnpm test`.

## Toolchain

- node v26.13.1, pnpm 10.7.1, tsc 5.9.3, biome 2.6.10
- @linq.ts/core 0.1.0, @linq.ts/lq 0.1.0

## Packed bundle sizes (fixtures/lq-sync, current dist)

| bundle | raw | gzip | ceiling raw | ceiling gzip | status |
|---|---|---|---|---|---|
| dist/bundle.js (base read) | 41139 | 11168 | 44000 | 11900 | PASS |
| dist/bundle.min.js (base read) | 16624 | 5036 | 17500 | 5100 | PASS |
| dist/bundle-cud.js (full write) | 86067 | 23229 | 81000 | 21000 | **OVER (known)** |
| dist/bundle-cud.min.js (full write) | 31872 | 8961 | 32000 | 8900 | **OVER (known)** |
| dist/bundle-cud-oops.js (no opt-in) | 41626 | 11282 | 47300 | 12500 | PASS |
| dist/bundle-cud-oops.min.js (no opt-in) | 16619 | 5035 | 18800 | 5400 | PASS |

The CUD overruns are the known pre-existing ceiling breaches named in the
design (full-write fixture exceeds ceilings; do NOT raise ceilings to hide
growth — §6.2 ratchets narrow ceilings down instead).

## Baselines for §6.2 comparisons

- basic-read: `dist/bundle.js` 41139 raw / 11168 gzip,
  `dist/bundle.min.js` 16624 raw / 5036 gzip
- ordered-read: same file (main.ts carries `orderby`); ordered-read
  minified 16624 / gzip 5036
- narrow-insert: `dist/bundle-cud-oops.min.js` is the no-opt-in control, not
  the narrow-insert target; narrow-insert baselines above serve as the
  pre-modularization reference until task 6.1 adds the insert-only fixture
- full-write: `dist/bundle-cud.js` 86067 / 23229,
  `dist/bundle-cud.min.js` 31872 / 8961

## Test failures (pre-existing, reproduced)

- `pnpm test` (root mocha): **590 passing, 0 failing.**
- No pre-existing failures to report separately.

## Notes

- Ceilings were NOT raised. Task 6.2 ratchets narrow ceilings from the
  numbers above; full-umbrella size is reported separately.

## Verified post-change measurements and completion decision

Measured after the archive-review transaction-guard fix on 2026-12-10:

- Base: 17132 minified / 5070 gzip bytes.
- Ordering-only: 17846 minified / 5311 gzip bytes (historical ordered baseline: 16624 / 5036).
- Insert-only: 24899 minified / 7280 gzip bytes (historical monolithic compiled write: 31872 / 8961).
- Full-memory compiled write: 36748 minified / 10018 gzip bytes.

The insert-only application removes 6973 minified bytes from the old monolithic write bundle. Base and ordered-read do not beat their historical baselines. The user accepted those clamp misses for this milestone; further base/ordering reductions are follow-up work. Current per-entry limits remain regression guards and feature-isolation controls pass.
