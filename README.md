<p align="center">
  <img src="https://linq-ts.emedware.dev/favicon.svg" width="96" height="96" alt="linq.ts logo" />
</p>

# linq.ts

[![npm version](https://img.shields.io/npm/v/@linq.ts/core.svg)](https://www.npmjs.com/package/@linq.ts/core)
[![npm downloads](https://img.shields.io/npm/dm/@linq.ts/core.svg)](https://www.npmjs.com/package/@linq.ts/core)
[![Support on Ko-fi](https://img.shields.io/badge/Support-Ko--fi-ff5e5b?style=for-the-badge&logo=kofi&logoColor=white)](https://ko-fi.com/emedware)

> 📚 [Documentation](https://linq-ts.emedware.dev/)

C# LINQ-style queries in TypeScript — one composable API over in-memory rows and SQL.

```ts
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-order'

const users = [
  { name: 'Alice', age: 22 },
  { name: 'Bob', age: 30 },
  { name: 'David', age: 40 },
]

// in-memory (sync: no await)
const names = from(users)
  .where((u) => u.age > 25)
  .orderBy((u) => u.age)
  .select((u) => u.name)
  .toArray()
// ['Bob', 'David']
```

```ts
import knex from 'knex'
import { KnexStore } from '@linq.ts/knex'

interface User { name: string; age: number }
const db = knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
try {
  await db.schema.createTable('users', (t) => { t.string('name'); t.integer('age') })
  await db('users').insert([{ name: 'Bob', age: 30 }, { name: 'David', age: 40 }])
  const provider = new KnexStore(db)

  // Compiled to parameterized SQL.
  const rows = await provider.from<User>('users')
    .where((u) => u.age > 25)
    .select((u) => ({ name: u.name, age: u.age }))
    .toArray()
  // [{ name: 'Bob', age: 30 }, { name: 'David', age: 40 }]
} finally {
  await db.destroy()
}
```

```ts
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-order'

const users = [
  { name: 'Alice', age: 22 },
  { name: 'Bob', age: 30 },
  { name: 'David', age: 40 },
]

// comprehension DSL — desugars to the same where/select/orderBy/join/groupBy calls
// (lq is a global — compiled, no import; sync: no await)
const rows = lq<string>`from u in ${users}
  where u.age > 25
  orderby u.age
  select u.name
`.toArray()
```


## Durable client batches & cache sync

Browser cached stores (`@linq.ts/idb/cache`) journal every push before dispatch
(`@linq.ts/core/durable-batches` + `@linq.ts/idb/durable-batches`): a close after
the remote commit but before the acknowledgement recovers by replaying the exact
frozen submission against a replay-capable endpoint (`describe().replay`, server
receipts in `@linq.ts/knex/cache-server`) — no duplicated effects, later local
edits survive. Uncertain outcomes surface as `reconciliation-required` for
explicit decisions (`recoverDurable()` / `discardDurableSubmission()`).

## Start here

Two paths, one API — pick yours:

- **Work with arrays and sets** — sync queries over in-memory rows, no database needed.
  Start at the docs collections path (`/collections` → quickstart → cookbook → semantics → imports).
- **Query and update data stores** — SQL via Knex (local SQLite walkthrough) and IndexedDB,
  with explicit binding, plan inspection, and transactions (`/data-stores`).

`lq` comprehensions are optional sugar in both paths (runtime tag or compiled plugin).
Consumer agent skills ship in the published core tarball (`skills/collection-recipes`,
`skills/data-store-queries`); manual discovery is documented in each `SKILL.md`.

## Packages

| Package | npm | What it does |
|---|---|---|
| `packages/core` | `@linq.ts/core` | Provider-neutral surface: `Queryable` / `SyncQueryable`, in-memory `from` / `range` / `repeat` / `empty`, CUD writes (`@linq.ts/core/provide`). Ships `skills/` (collection-recipes, data-store-queries). |
| `packages/knex` | `@linq.ts/knex` | SQL provider: `KnexStore`, `KnexQueryable`, deferred `toSQL()` / `toQueryPlan()` / streaming. |
| `packages/idb` | `@linq.ts/idb` | IndexedDB provider for the browser. |
| `packages/google-sheets` | `@linq.ts/google-sheets` | Native-table Google Sheets provider (spreadsheet as database). |
| `packages/mongodb` | `@linq.ts/mongodb` | MongoDB aggregation provider: `MongoProvider`, deferred `toPipeline()` / `toQueryPlan()` / cursor streaming. |
| `packages/postgrest` | `@linq.ts/postgrest` | Read-only PostgREST provider with deferred queries, request inspection and range-based paging. |
| `packages/lq` | `@linq.ts/lq` | `lq` tagged-template DSL (`.` runtime, `./plugin` build plugin, `./grammars` editor grammars). |
| `apps/editors` | private, never on npm | TS Server plugin + VSCode extension (`emedware.vscode-lq`): diagnostics + semantic tokens for `lq` templates. See its [README](./apps/editors/README.md). |

Related entry points: `@linq.ts/core/provide` (parsers + `MemCrudProvider` + engine pieces re-exported for providers),
`@linq.ts/lq/plugin` (build plugin, node-only), `@linq.ts/lq/grammars` (pure grammar builders).

## Quickstart

```sh
pnpm install
pnpm build
pnpm test
```

```ts
import { from, range } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-order'
import '@linq.ts/core/mem-aggregate'

// filtering + projection + paging + aggregates (sync: no await)
const page = from(users)
  .where((u) => u.department === 'IT')
  .orderBy((u) => u.age)
  .skip(10)
  .take(10)
  .select((u) => ({ name: u.name, age: u.age }))
  .toArray()

const n = range(1, 10).sum() // 55
```

Deferred + inspectable on SQL:

```ts
const q = provider.from<User>('users').where((u) => u.age > 25).take(10)
q.toSQL() // { sql, bindings } — no query executed
await q.toArray() // executes
for await (const row of q) { /* cursor streaming, no full buffering */ }
```

## Deferred execution

Queries compose lazily — nothing runs until a terminal (`toArray()`, `first()`, `count()`,
`toSQL()` never executes). See [`packages/core`](./packages/core/README.md) for the
in-memory model, [`packages/knex`](./packages/knex/README.md) for SQL lowering +
`executedQueries` budgets, [`packages/lq`](./packages/lq/README.md) for the DSL.

## Repo layout

```text
packages/core/src/   query.ts (Queryable/SyncQueryable shape) · mem-linq.ts (in-memory roots)
                      cud.ts (writes) · parse.ts/nodes.ts/lx-types.ts (lambda → IR) · provide.ts (provider re-exports)
packages/knex/src/    index.ts (KnexQueryable/Provider) · engine.ts (IR → parameterized SQL)
packages/lq/src/      index.ts (lq tag) · parser.ts/desugar.ts (parse + desugar)
                      plugin.ts (build plugin) · grammar-def.ts/grammars.ts (editor grammars)
                      keywords.ts (shared keyword tables)
apps/editors/src/     index.ts (TS Server plugin) · extension.ts (VSCode provider) · typecheck.ts
openspec/specs/       normative specs (query-*, provider-knex, lq-*, cud-*, ...)
```

## Commands

```sh
pnpm build            # build all packages
pnpm test             # mocha (packages/**/tests + apps/**/tests)
pnpm check            # check:imports + check:publish + check:grammars + check:docs
pnpm check:docs       # executable snippets, expected outputs, route/search links, skill resources
pnpm verify:release   # credential-free release gate (see below)
pnpm test:parity      # shared execution-parity matrix (no credentials)
pnpm test:browser      # rebuild idb-browser fixture from tarballs + native Chromium checks
pnpm biome            # formatter + linter
```

## Release verification (`pnpm verify:release`)

One credential-free command that runs every required local stage in order
and exits nonzero naming the first failing stage:

1. `build` — all workspace packages.
2. `typecheck` — repo-wide `tsc --noEmit`.
3. `tests` — mocha suite.
4. `biome check .` — non-mutating lint/format check (no `--write`).
5. `check` — `check:imports` + `check:publish` + `check:grammars` + `check:docs`.
6. `package-contents` — inspect npm/pnpm tarball exports, license, and dependency versions.
7. `browser` — build the packed IndexedDB fixture and run native Chromium checks.
8. `consumer-smoke` — `sh fixtures/consumer-smoke/refresh.sh`: rebuild +
   repack core/lq/knex, clean tarball install, then inside the fixture
   `check:resolution` (fixture-local paths) → `check:exports` (every
   declared ESM/CJS condition + skills/README metadata; side-effect
   modules in isolated processes) → `check:types` (NodeNext ESM/CJS +
   Bundler consumers, no path mappings, no `skipLibCheck`) →
   `check:examples` (core quickstart + runtime lq + bundler-compiled lq
   with fixed expected output) → `check:minimal` (runtime lq without
   optional peers) → `check:plugin` (real `lqPlugin` compile with
   documented peers) → `check:dual-path` (packed skill resources +
   recipe examples + `check:docs` + clean-tarball install +
   lq-sync bundle assertions, rebased after collection-membership
   with 3% headroom — see fixtures/lq-sync/README.md) →
   `check:readmes` (actual introductory Markdown snippets) → `check:knex`
   (packed SQL provider binding, writes, commit, rollback).
9. `sheets-fixture-build` — `sh fixtures/sheets-fe/refresh.sh`
   (build only; live OAuth execution stays manual).
10. `parity` — `pnpm test:parity`: deterministic shared read/write scenarios
   for fluent, runtime lq and build-plugin compiled lq on memory and
   Knex/SQLite (S1 filter/project, S2 ordered paging, S3 explicit bind with
   quoted SQL-like text, S4 select-into join, S5 group aggregate filter,
   writes, transactions, plugin controls). Failure names the scenario,
   provider and execution mode.
11. `sqlite-cli` — `sh fixtures/sqlite-cli/refresh.sh`: rebuild + repack
   core/lq, clean tarball install, then the credential-free SQLite
   report/write example (parameterized report, committed write, sentinel
   rollback) with deterministic output and nonzero failure status.
   The SQLite side runs through the fixture's own `knex` install.

Tool prerequisites: Node 22+, Chromium, `tar`, `npm` (fixture installs), the repo's pnpm
toolchain, and for the plugin stages `esbuild` + `unplugin` +
`magic-string` (fixture devDependencies). No Google or database service
credentials are needed — and none are read.

Live Sheets checklist (separate, manual): run the Sheets fixture's live
OAuth flow against a test sheet and confirm read/write round-trips; this
is never part of `verify:release` output.

The release gate also checks npm/pnpm package contents and runs the native
Chromium IndexedDB fixture. Every required stage runs or the command fails.

## Publishing

Run **Actions → Publish engine packages** on the reviewed release revision.
Configure [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)
for each public package with GitHub repository `emedware/linq.ts` and workflow
filename `publish-engine.yml`. The workflow uses OIDC without an npm token.

Leave **dry-run** enabled to review the plan and test the tarballs. To publish,
run again on the same revision with dry-run disabled. The npm dist-tag defaults
to `latest`. Each run checks npm again, so a retry skips versions already published.

- **single** allows independent patch bumps on the current major.minor line.
- **line-cut** allows a coordinated major.minor change across all public packages.
- Both modes reject stale versions and mixed local lines. Private packages are excluded. No Git tags are required.

Preview the registry comparison locally with `node scripts/publish-plan.mjs single`.
The workflow runs `pnpm verify:release`, then packs all selected libraries using
pnpm so `workspace:^` becomes a caret range. It publishes the resulting tarballs
with npm, starting with Core when selected. The workflow never bumps versions.
