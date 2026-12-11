# IDB browser fixture (workspace-excluded dogfood app)

Vite + TypeScript inventory over native IndexedDB via the packed library:
`@linq.ts/idb` + `@linq.ts/core` are installed from local tarballs, like an
external user — never through the `workspace:` protocol. No backend, no
credentials, no IndexedDB polyfill: the production build runs against the
real browser `indexedDB` implementation.

Root `pnpm-workspace.yaml` intentionally has no `fixtures/*` entry, and root
gates (`check:publish`, `check:imports`, `typecheck`) ignore this directory.
Its own `npm install` creates a fixture-local `node_modules` + lockfile.

## Prerequisites

- Node 20+ and npm (fixture install/build use `npm`, not pnpm).
- A Chromium binary for `npm run test:browser`: `npx playwright install chromium`
  (any Playwright Chromium build works), or set `CHROME_PATH=/path/to/chrome`.
  Without it the check exits nonzero with setup guidance instead of passing silently.

## Setup (clean-machine install)

```sh
# From the repo root: rebuild libs, repack tarballs, wipe node_modules,
# reinstall the fixture from the tarballs, verify the build.
sh fixtures/idb-browser/refresh.sh
sh fixtures/idb-browser/refresh.sh --dev  # same + starts npm run dev
```

Inside `fixtures/idb-browser` the same via npm:

```sh
npm run refresh        # rebuild + repack + reinstall + build
npm run dev            # vite dev server on http://127.0.0.1:5313
npm run build          # typecheck + production build
npm run preview        # serve dist/ on http://127.0.0.1:5313 (strict port)
npm run test:browser   # production-build checks in isolated Chromium
```

`package.json` pins `file:./vendor/*.tgz`; verify with
`npm ls @linq.ts/idb @linq.ts/core` (no `workspace:`) and confirm
`git status` on root `pnpm-workspace.yaml` stays clean.

The build must contain no `workspace:` alias and no runtime
`fake-indexeddb` (the string only appears inside the provider's
missing-global error message). Native `indexedDB` is used directly.

## Seed, marker and reset semantics

- Declared schema: one `inventory` store (`keyPath: 'id'`, `by-category`
  index on `category`), database `linq-idb-browser-fixture`.
- Deterministic seed: 8 items across `fruit` / `veg` / `office` / `tools`
  with duplicate quantities (sort tie-break) and 3 pages of 3.
- Initialization marker: a reserved row (`id: -1`, `kind: 'fixture-init'`)
  in the same store records that seeding happened. Every inventory query
  filters it out (`kind !== 'fixture-init'`), so it never appears in rows,
  counts or group summaries.
- Reload does not duplicate seeds: when the marker is present, `ensureSeeded`
  returns without writing.
- Delete-all stays empty across reload: it removes inventory rows only and
  keeps the marker, so no reseed is triggered.
- **Reset fixture** is the only reseed path: it deletes inventory rows and
  the marker, then reseeds. It touches no other database on the origin.

## Walkthrough (expected seed outcomes)

Against `npm run dev` or `npm run preview` (`http://127.0.0.1:5313`):

1. On load the status becomes `ready`; page 1 shows ids `3, 6, 8`
   (quantities 2, 2, 4 — ascending with id tie-break), `showing 3 of 8`,
   and 4 category summaries (`fruit: 3`, `veg: 2`, `office: 2`, `tools: 1`).
2. Category `veg` shows ids `3, 5` and resets paging to page 1.
3. `page 2` shows ids `1, 2, 5`; category `zzz-none` shows
   `No items match the current filters.` with no stale rows.
4. Insert `id 9 / Iodine / tools / qty 6` → `inserted #9`, 9 rows.
   Inserting id 9 again shows `insert failed` and keeps 9 rows.
5. Update id 9 to qty 1 → `updated #9`; delete id 3 → `deleted #3`.
6. Reload: 8 rows persist (updated `#9 qty 1` present, `#3` absent),
   with no duplicated seeds.
7. **Delete all** → 0 rows; reload stays empty (marker excluded, never listed).
8. **Reset fixture** → the original 8 seeded rows return.
