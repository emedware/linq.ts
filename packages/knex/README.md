<p align="center">
  <img src="https://linq-ts.emedware.dev/favicon.svg" width="96" height="96" alt="linq.ts logo" />
</p>

# @linq.ts/knex

[![npm version](https://img.shields.io/npm/v/@linq.ts/knex.svg)](https://www.npmjs.com/package/@linq.ts/knex)
[![npm downloads](https://img.shields.io/npm/dm/@linq.ts/knex.svg)](https://www.npmjs.com/package/@linq.ts/knex)
[![Support on Ko-fi](https://img.shields.io/badge/Support-Ko--fi-ff5e5b?style=for-the-badge&logo=kofi&logoColor=white)](https://ko-fi.com/emedware)

> 📚 [Documentation](https://linq-ts.emedware.dev/)

SQL provider for `linq.ts`: the same `Queryable` shape as in-memory, lowered to a
single parameterized statement per terminal (identifiers → `??`, values → `?` — never
interpolated). Includes deferred inspection (`toSQL()` / `toQueryPlan()`), cursor
streaming, the `executedQueries` statement-budget tests, and a SQL-backed CUD
executor (`KnexStore` + `KnexTransaction`, database-side `mergeFrom` on
PostgreSQL 15+, one-statement `deleteFrom` on every dialect).

```ts
import knex from 'knex'
import { KnexStore } from '@linq.ts/knex'

interface User { name: string; age: number }
const db = knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
try {
await db.schema.createTable('users', (t) => { t.string('name'); t.integer('age') })
await db('users').insert([{ name: 'Bob', age: 30 }, { name: 'David', age: 40 }])
const provider = new KnexStore(db)

const rows = await provider
  .from<User>('users')
  .where((u) => u.age > 25)
  .orderBy((u) => u.age)
  .select((u) => ({ name: u.name, age: u.age }))
  .toArray()

// deferred: inspect without executing (executedQueries stays empty)
const q = provider.from<User>('users').where((u) => u.age > 25).take(10)
q.toSQL() // { sql, bindings }
q.toQueryPlan() // [ { sql, bindings } ] — single statement today

// cursor streaming: never buffers the full set
for await (const row of q) { /* … */ }

// writes: table() roots carry the table handle; views stay read-only
const users = provider.table<User>('users')
await provider.execute(users, { kind: 'insert', rows: [{ name: 'Ada', age: 36 }] })
await provider.execute(users, { kind: 'update', match: { name: 'Ada' }, patch: { age: 37 } })
await provider.executeReturning(users, { kind: 'delete', match: (u) => u.age < 18 })

const trx = await provider.beginTransaction()
await trx.execute(users, { kind: 'insert', rows: [{ name: 'Bo', age: 41 }] })
// scoped read on the transaction connection: observes the staged insert,
// rejects after commit/rollback (direct named transactions bind this)
await trx.query(users).toArray()
await trx.commit() // or await trx.rollback()

// Direct transactions bind the named roots to the transaction connection.
await provider.transaction({ users }, async ({ users }) => {
  await users.insert([{ name: 'Cara', age: 28 }])
})
} finally {
  await db.destroy()
}
```

## What lives where

| File | What it does |
|---|---|
| `src/index.ts` | `KnexStore` (`from(tableName)` roots, DB-side `range` / `repeat` / `empty` via recursive CTE), `KnexQueryable` (full `Queryable` over one `Knex.QueryBuilder`), `KnexClientRowsQueryable` (post-client-side-set-op rows). Writes: `KnexTable` (`table(name)` writable roots), `KnexTransaction` (parent owner, transaction connection, commit/rollback, scoped `query`). |
| `src/engine.ts` | `DbValue` IR → parameterized SQL: `toKnexExpr` (total translation), `toKnexWhere` / `toKnexSelect` / `toKnexOrderChain` / `toKnexJoin` / `toKnexGroupBy` / `toKnexGroupJoin` / `toKnexSetOp`, `postProcessKnexQuery` (boolean-marker + `_values` decoding), `KnexQueryState`. |

Boolean columns travel as `CASE WHEN <cond> THEN <true-marker> ELSE <false-marker> END`
(private-use-area characters) so sqlite `0/1` round-trips to `true/false`; scalar
`select(u => u.col)` projects a single `value` column unwrapped by `toArray()`.

## Key behaviors

* **Deferred** — every operator clones the builder (`cloneWith`, `composed: true`);
  only terminals (`toArray()`, `first()`, `count()`, `any()`, …) execute.
  `probe(N)` uses `LIMIT N` (e.g. `first` → 1 row, `single` → 2 rows).
* **`aggregateBase()`** — paging (`skip`/`take`) wraps the composed query as
  `from(<built> as __agg)` before aggregates so counts respect the window.
* **Set ops** — Knex↔Knex stays one statement (`UNION` / `UNION ALL` / `INTERSECT` / `EXCEPT`);
  branches with `orderBy`/`limit` wrap as `select * from (<branch sql>)` (sqlite rejects
  bare `… union … order by`). Mixed Knex↔rows materialize client-side (`fromRowsClient`).
  `unionBy` keeps first-per-key via `ROW_NUMBER() OVER (PARTITION BY key)`;
  `intersectBy`/`exceptBy` use `WHERE [NOT] IN (<inner keys subquery>)` — plain-column keys only.
* **Joins** — `join(innerTable | KnexQueryable, outerKey, innerKey, result, mode)` with
  `__outer.*` / `__inner.*` scope-qualified columns, aliased inners (`__jN`) and composed
  inners embedded as `(<subquery SQL>) as __sqN`. `groupJoin` is one statement:
  `LEFT JOIN … GROUP BY outer-key`, outers via `MIN()`, `g` aggregates via
  `COUNT/SUM/AVG/MIN/MAX(CASE WHEN <where-filters> …)`. Plain-column keys only;
  grouped outers entering a join wrap as `from(<grouped sql>) as __sqoN`.
* **Not supported on SQL** (explicit throw, materialize first): `aggregateBy` arbitrary
  folds (use `groupBy` + `sum/count/avg/min/max`), `reverse()` without ordering,
  `order()`/`orderDescending()` without a scalar selection, `join`/`groupJoin` of
  in-memory rows, chained ops after a client-side set op, non-plain-column
  `unionBy`/`intersectBy`/`exceptBy`/`distinctBy` keys. `cast()` runs client-side after
  materialization.
* **CUD result modes** — `execute` returns affected counts; `executeReturning`
  returns post-images for `insert`/`update`/`upsert` and pre-images for `delete`
  (sqlite delete pre-reads in the same transaction, since sqlite
  `delete().returning()` resolves to a count). Requests that need `RETURNING` on a
  dialect without it reject *before* mutation. Function patches evaluate against
  current-row snapshots inside a transaction and require rows identifiable by a
  unique `id` column; `expected: 'one'` is checked by a pre-write count in the
  same scope. Upsert uses the explicit `insert` row on a miss.
* **Source-driven delete (`deleteFrom`)** — every dialect, one statement: `DELETE WHERE EXISTS (source subquery)` with the match compiled against the deleted table and the `__s` source alias. Incompatible sources and untranslatable matches reject before mutation; hit-set coverage of the whole table needs `allowFullTable`; `expected: 'one'` counts hits pre-write; `rows` mode uses `RETURNING *` on pg-family dialects and a same-transaction pre-read on sqlite-family ones.
* **SQL-native merge (`mergeFrom`)** — PostgreSQL 15+ only (other dialects reject
  before writing). The source must be a compatible Knex query from the same
  provider (including grouped aggregate sources — the subquery stays in the
  database, never materialized to JS). Match must be `target.<col> ===
  source.<col>` conjuncts; both actions compile to parameterized SQL
  (`MERGE INTO … WHEN MATCHED THEN UPDATE … WHEN NOT MATCHED THEN INSERT …`).
  Unique match keys are enforced by SQL-side preflights in the transaction
  (duplicates either way reject with the target untouched). `executeReturning`
  needs PostgreSQL 17+ (`MERGE … RETURNING`); live integration tests run when
  `PG_CONNECTION_STRING` is set (`tests/cud-merge-pg.test.ts`, `pg` devDependency).

## Diagnostics

* Statement budgets: `tests/diagnostics.test.ts` asserts one statement per composed
  query (`where/order/skip/take/distinct/join/groupBy/aggregates`); check
  `tests/provider.ts:executedQueries` (exhaustive sql + bindings log).
* Error catalog: `… is not supported on Knex: …` / `… materialize with toArray() first`,
  `Bare '__outer' has no column: use '__outer.<column>'`, `Join-scoped column '…'
  compiled outside a join: this is a provider bug`, `Unsupported expression for
  Knex: '…'`, `String operator '…' requires a literal search argument`.

## Cache tracking (optional entry; server-only)

Canonical server entry: **`@linq.ts/knex/cache-server`** (Node + Knex driver).
`@linq.ts/knex/cache` is a **deprecated server-only compatibility alias** of
`cache-server` for the current compatibility window — same exports, kept so the
previously published path keeps working. It must never be imported by browser
clients, and it intentionally does not export the fetch client.

```ts
// Server (Node): tracking setup + synchronization server
import { setupCacheTracking, KnexCacheServer } from '@linq.ts/knex/cache-server'
// or the deprecated alias: '@linq.ts/knex/cache'

// Browser client: generic injected-fetch transport from core — no Knex import
import { createFetchCacheTransport } from '@linq.ts/core/cache-http'
const transport = createFetchCacheTransport('https://sync.example/api')
```

`setupCacheTracking(knex, descriptor)` (SQLite + PostgreSQL, idempotent)
validates stable primary keys (composite supported), discovers or accepts
declared foreign keys, bootstraps existing rows under a write lock, and installs
insert/update/delete triggers that maintain companion metadata under a per-store
transactional clock — raw SQL writers are tracked in their own transactions.
`KnexCacheServer` implements the store-cache-sync contract: opaque-cursor
bootstrap/incremental/paginated pulls, whole-batch conditional push (one
conflict refuses everything), desired-state no-ops, `creationRequestId` retry
recognition with fingerprint checks, and FK-ordered temp-ID remapping.
`maintain(...)` reclaims tombstones/receipts and expires older cursors (call it
from your scheduler).

Replay-capable durable batches: when clients send a stable `batchRequestId`
+ `replayEpoch`/`replayToken` (negotiated via `describe().replay`, additive),
the server stores a whole-batch receipt transactionally in the same
transaction as the accepted push (or as a terminal refusal) and returns the
original result for duplicates. Deploy `setupCacheTracking` before enabling
client replay; `maintain()` advances replay epochs and reclaims expired
receipts — expired requests are rejected, never re-executed.
`createCacheHttpHandlers(server)` (from `cache-server`, re-exported from
`@linq.ts/core/cache-http-server`) mounts the transport behind
framework-neutral handlers; hosts own authentication/routing and supply
`authGeneration` so cursors are scoped to the authorized namespace. The browser
client stays in `@linq.ts/core/cache-http` so Knex/driver/server code never
enters a browser bundle. Installing this package still requires its declared
dependencies (`knex`, `@linq.ts/core`) — entry separation governs runtime/
bundle graphs, not package installation.
