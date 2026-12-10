---
name: lq-build
description: Wire the @linq.ts/lq build plugin (validate-only vs compile, tag option), declare lq as a global instead of importing @linq.ts/lq, and use the fake-sync pattern over @linq.ts/core/sync for fully compiled parser-free bundles. Use when setting up compiled lq in any bundler, removing the lq runtime import, or dogfooding sync lq.
---

# lq Build Skill

Ship `lq` templates with no parser in the bundle: the plugin validates at
build time and compiles analyzable templates to plain method calls.

## 1. Wire the plugin

The plugin is node-only (`@linq.ts/lq/plugin`, unplugin-compatible: vite,
rollup, webpack, esbuild). Two modes, one `tag` option:

```ts
import { lqPlugin } from '@linq.ts/lq/plugin'

// vite.config.ts
import { defineConfig } from 'vite'
export default defineConfig({
  plugins: [lqPlugin({ mode: 'compile' })], // or { mode: 'validate-only' } (default)
})
```

```js
// rollup.config.mjs
import { lqPlugin } from '@linq.ts/lq/plugin'
export default {
  input: 'src/main.ts',
  output: [{ file: 'dist/bundle.js', format: 'es' }],
  // Sync builds: flavor 'sync' emits the sync helper + sync from import.
  plugins: [lqPlugin({ mode: 'compile', flavor: 'sync' })],
}
```

```ts
// esbuild (build script)
import { build } from 'esbuild'
import { lqPlugin } from '@linq.ts/lq/plugin'
await build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  outfile: 'dist/bundle.js',
  plugins: [lqPlugin({ mode: 'compile' })],
})
```

- `validate-only` (default): scans for `` <tag>`...` `` templates, parses
  each, and fails the build with the same clause-index diagnostics the
  runtime tag throws (e.g. `lq: clause 2 (where) … 'unknown range variable'`).
- `compile` (opt-in): rewrites every language-valid template
  to `from(...).where(...).select(...)` chains (reads) and direct-verb
  write calls via `@linq.ts/lq/emit` helpers (writes). Language-valid means
  accepted by shared language validation — including member-`from` with live
  outer variables, scalar/object `select … into` joins, and left joins after
  continuations. Language-invalid templates fail the build with the shared
  diagnostic — compile mode never preserves a recognized template as runtime
  fallback.
- `tag` (default `'lq'`): match a custom/global tag name
  (`lqPlugin({ mode: 'compile', tag: 'linq' })` compiles `` linq`...` ``).
- `flavor` (default `'async'`): `'sync'` emits `constructLqEmitWriteSync` +
  `__from` (guarded `@linq.ts/lq/emit-sync` + `@linq.ts/core/sync` imports)
  so sync bundles never retain the async write class (`WriteOnlyQueryable`,
  `MemQueryable`, promise machinery). Use `'sync'` for sync-bundle builds
  like `fixtures/lq-sync`. The plugin ALSO injects static bare imports for
  each required memory feature (`import '@linq.ts/core/mem-order'`,
  `import '@linq.ts/core/mem-insert'`, …) — derived from lowered operations,
  deduplicated across all templates, skipping ones the app already wrote.
  Migrations without the plugin's compile mode add those imports by hand
  (one line, any file in the app); read templates emit no write-plugin
  import and bundle read-only. `'async'` (default + explicit) injects no
  memory imports — async memory apps import their narrow plugins (or the
  full `@linq.ts/core/mem` umbrella) explicitly; Knex/provider-native ops
  need none.
  Generic calls (`` lq<Row>`...` ``) work with any tag.

Verify wiring with an invalid template: the build must fail naming the
clause index and range variable. Then check a valid read compiles to
`.where((u) => …).select((u) => …)` in the output.

## 2. Declare `lq` as a global (no runtime import)

Compiled output references only method calls + `@linq.ts/lq/emit` helpers
(for writes) — never the `lq` tag value. So sources need no
`from '@linq.ts/lq'` import: declare the tag as an ambient global and let
the plugin erase every template at build time.

```ts
// src/lq-global.d.ts — one import covers the whole sync surface:
import type { SyncLqTag } from '@linq.ts/lq/sync-types'

declare global {
  const lq: SyncLqTag
}
```

`@linq.ts/lq/sync-types` also re-exports everything a sync consumer needs
alongside the tag — no second type import from `@linq.ts/core/sync`:
`SyncQueryable`, `SyncWriteOnlyQueryable`, `SyncMemTable`, `SyncMemStore`,
`WriteExecutor`, `WriteCommandOptions`, `PendingWriteOptions`,
`WriteResultMode`. The async side mirrors this: `LqTag` (= `typeof lqTag`,
the async tag signature) is exported from the `@linq.ts/lq` main entry for
ambient-global declarations. (The `from` root factory and `writeOptions` /
`writeOptionsSync` stay runtime imports from `@linq.ts/core/sync` /
`@linq.ts/core` — they have runtime values, so they can't live in a
type-only module.)

Rules:

- With `mode: 'compile'`, the bundle contains no
  `lq` parser/desugar code: assert the output has no `unknown range
  variable`, `desugar`, `constructLqWrite`, or `acorn` markers.
- Compile-only consumers ship no fallback: no `globalThis.lq` assignment, no
  runtime parser import. `validate-only` mode (or explicit runtime use) is
  the only path that needs a runtime tag value.
- Provider limits are execution-time, not build-time: member-`from` on Knex
  and scalar-`into` keys on SQLite reject explicitly when run — the build
  still succeeds. Stay provider-native, or materialize with `toArray()` first.
- The runtime entry (`.`) stays parser-free-safe: never import `./plugin`
  (node-only) from runtime code — enforced by the import-boundary test.

## 3. Fake-sync pattern over `@linq.ts/core/sync`

Type the global as the sync surface and back it at build time with compiled
calls over `@linq.ts/core/sync` roots. No async import, no promise in the path:

```ts
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-insert' // one additive import enables sync inserts
// (or '@linq.ts/core/mem' for every read/write family)

// Even numbers from one Set into another — one `lq` command:
const source = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ n })))
const target = new Set<{ n: number }>()
const targets = from(target) // SyncMemTable: sync insert/update/delete verbs

lq`insert in ${targets} from e in ${source} where e.n % 2 === 0 select { n: e.n }`

console.log([...target].map((r) => r.n)) // [2, 4, 6, 8]
```

Notes:

- `from(Set)` over object rows returns a writable `SyncMemTable` shell with sync
  verbs — but only with the matching write plugin imported (hand-written, one
  line, any file in the app: `mem-insert` for inserts, `mem-update` /
  `mem-delete` / `mem-merge` for the other verbs, or the full `mem` umbrella).
  Without it, tables throw the missing-plugin error on
  write; non-Array/Set iterables (generators etc.) are read-only either way.
- Compiled writes are parser-free via direct-verb emission (no
  `constructLqWrite` import): placeholder expressions evaluate once at
  construction, guards run at execution. Language-invalid writes fail the
  build with the shared diagnostic. Sync builds (`flavor: 'sync'`) emit
  `constructLqEmitWriteSync` (non-thenable `SyncWriteOnlyQueryable`) and
  route base detection through the injected sync `__from` from
  `@linq.ts/core/sync` — fix plain-iterable read sources and keep the async
  write class out of the bundle.
- Version note: when the real sync `lq` entry lands (`add-sync-lq`,
  e.g. `lqSync` + `constructLqWriteSync`), prefer it over this typing-level
  pattern — the global declaration shape stays the same, only the tag type
  and backing import change.
