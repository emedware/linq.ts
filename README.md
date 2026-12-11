# linq.ts

C# LINQ-style queries in TypeScript — one composable API over in-memory rows and SQL.

```ts
import { from } from '@linq.ts/core'

// in-memory
const names = await from(users)
  .where((u) => u.age > 25)
  .orderBy((u) => u.age)
  .select((u) => u.name)
  .toArray()
// ['Bob', 'David']
```

```ts
import knex from 'knex'
import { KnexQueryProvider } from '@linq.ts/knex'

const db = knex({ client: 'sqlite3', connection: { filename: ':memory:' } })
const provider = new KnexQueryProvider(db)

// same shape, compiled to parameterized SQL (identifiers → `??`, values → `?`)
const rows = await provider
  .from<User>('users')
  .where((u) => u.age > 25)
  .select((u) => ({ name: u.name, age: u.age }))
  .toArray()
```

```ts
import { lq } from '@linq.ts/lq'

// comprehension DSL — desugars to the same where/select/orderBy/join/groupBy calls
const rows = await lq<User>`
  from u in ${users}
  where u.age > 25
  orderby u.age
  select u.name
`.toArray()
```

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
| `packages/knex` | private (`@linq.ts/knex`, local tarball only) | SQL provider: `KnexStore`, `KnexQueryable`, deferred `toSQL()` / `toQueryPlan()` / streaming. Install from `./vendor/*.tgz` built from this repo — never from the npm registry. |
| `packages/idb` | private (`@linq.ts/idb`, local tarball only) | IndexedDB provider. Same local-tarball rule as knex. |
| `packages/lq` | `@linq.ts/lq` | `lq` tagged-template DSL (`.` runtime, `./plugin` build plugin, `./grammars` editor grammars). |
| `apps/editors` | private, never on npm | TS Server plugin + VSCode extension (`linq-ts.lq`): diagnostics + semantic tokens for `lq` templates. See its [README](./apps/editors/README.md). |

Related entry points: `@linq.ts/core/provide` (parsers + `MemCrudProvider` + engine pieces re-exported for providers),
`@linq.ts/lq/plugin` (build plugin, node-only), `@linq.ts/lq/grammars` (pure grammar builders).

## Quickstart

```sh
pnpm install
pnpm build
pnpm test
```

```ts
import { from, range } from '@linq.ts/core'

// filtering + projection + paging + aggregates
const page = await from(users)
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
6. `consumer-smoke` — `sh fixtures/consumer-smoke/refresh.sh`: rebuild +
   repack core/lq, clean tarball install, then inside the fixture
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
   with 3% headroom — see fixtures/lq-sync/README.md).
7. `sheets-fixture-build` — `sh fixtures/sheets-fe/refresh.sh`
   (build only; live OAuth execution stays manual).
8. `parity` — `pnpm test:parity`: deterministic shared read/write scenarios
   for fluent, runtime lq and build-plugin compiled lq on memory and
   Knex/SQLite (S1 filter/project, S2 ordered paging, S3 explicit bind with
   quoted SQL-like text, S4 select-into join, S5 group aggregate filter,
   writes, transactions, plugin controls). Failure names the scenario,
   provider and execution mode.
9. `sqlite-cli` — `sh fixtures/sqlite-cli/refresh.sh`: rebuild + repack
   core/lq, clean tarball install, then the credential-free SQLite
   report/write example (parameterized report, committed write, sentinel
   rollback) with deterministic output and nonzero failure status.
   Knex stays fixture-private (never packed or published).

Tool prerequisites: Node 20+, `npm` (fixture installs), the repo's pnpm
toolchain, and for the plugin stages `esbuild` + `unplugin` +
`magic-string` (fixture devDependencies). No Google or database service
credentials are needed — and none are read.

Live Sheets checklist (separate, manual): run the Sheets fixture's live
OAuth flow against a test sheet and confirm read/write round-trips; this
is never part of `verify:release` output.

Browser dogfood work has not registered a required `verify:release`
command yet, so it is not claimed as covered. Until it does, no
stage is silently skipped — every listed stage runs or the command fails.
