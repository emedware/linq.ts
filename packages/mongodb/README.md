<p align="center">
  <img src="https://linq-ts.emedware.dev/favicon.svg" width="96" height="96" alt="linq.ts logo" />
</p>

# @linq.ts/mongodb

Read-only MongoDB aggregation provider for `linq.ts`: the same `Queryable` surface as in-memory/Knex, lowered to one aggregation pipeline per terminal. The caller owns the driver client; the provider never closes it.

```ts
import { MongoClient } from 'mongodb'
import { MongoProvider } from '@linq.ts/mongodb'

interface User { id: number; name: string; age: number; dept: string }
const client = new MongoClient('mongodb://127.0.0.1:27017/?directConnection=true')
await client.connect()
try {
  const provider = new MongoProvider(client.db('app'), {
    schemas: {
      users: {
        id: { kind: 'number' },
        name: { kind: 'string' },
        age: { kind: 'number' },
        dept: { kind: 'string' },
      },
    },
  })
  const rows = await provider
    .from<User>('users')
    .where((u) => u.age > 25)
    .orderBy((u) => u.age)
    .select((u) => ({ name: u.name, age: u.age }))
    .toArray()
  // [{ name: 'Ada', age: 36 }, ...]

  // Deferred inspection: no commands until a terminal.
  const q = provider.from<User>('users').where((u) => u.age > 25).take(10)
  q.toPipeline() // { collection, stages } — BSON-preserving clone, no credentials
  q.toQueryPlan() // [ { collection, stages } ] — single plan today

  // Cursor streaming: closes on early break, errors, and cancellation.
  for await (const row of q) { /* ... */ }
} finally {
  await client.close() // caller-owned: the provider never closes it
}
```

## Setup: collection roots and caller ownership

- `new MongoProvider(db, { schemas, codecs })` takes a caller-owned driver `Db`. Every terminal creates a fresh aggregate cursor read; composition and `toPipeline()` inspection send no commands. The provider closes only provider-created cursors (`finally` on completion, iterator return, errors, cancellation) and never calls `client.close()`.
- **Raw reads preserve shape**: missing fields stay missing and driver-native BSON values (`ObjectId`, `Date`, `Long`, `Decimal128`) survive without JSON round-tripping. Raw reads need no schema.
- **Evaluated fields need declared scalar schemas**: every field referenced by a predicate, join key, computed projection, sort, group key, or aggregate argument must be declared (`number | string | boolean`, dotted paths, `nullable` for missing-or-null). Querying an undeclared field fails before any I/O instead of guessing types. Types: `schemas: { users: { age: { kind: 'number' } } }`.
- There are no writable roots: the provider exposes no `table()`, no writes, no transactions (`beginTransaction` rejects). `empty()` returns no rows without commands.

## Null/missing rules and scalar validation costs

- Missing declared fields normalize to `null` (`$ifNull`) for query evaluation and projected fields; explicit `null` behaves identically. Raw documents keep their original shape.
- Before evaluated expressions run, server-side type guards reject incompatible array or object values with a contextual type error (`MongoDB scalar validation failed on collection '<c>' (fields: ...)`) instead of letting MongoDB implicit array matching silently change semantics. Mixed-type comparisons error against the real server rather than comparing across types.
- Guards add pipeline work and can limit index use: schema constraints are visible in `toPipeline()`, representative filters should be checked with `explain` (see live tests), and not every predicate is index-backed. Documented null order: null-first ascending, null-last descending; collation is simple/binary for the baseline — incompatible collation configuration rejects instead of promising memory string ordering.

## Projection behavior and inspection sensitivity

- Stages emit in logical composition order; filters are never moved ahead of windows. Scalar `select(u => u.col)` projects one field unwrapped by `toArray()`; flat object projections use generated internal fields with a decoder and explicitly suppress `_id` unless the projection selects it. `filter-after-window` keeps the window: the result contains exactly the requested fields from the original window.
- `toPipeline()` / `toQueryPlan()` return BSON-preserving clones (never the live pipeline, never driver execution). Literal values in plans can be sensitive — inspection output may carry bound data.
- Guard generation rejects `$out`/`$merge`/arbitrary raw-stage injection by construction: no raw stage entry exists.

## Expression support

- Scalar comparisons, nested boolean expressions, arithmetic (string `+` concatenates), `??`, ternaries, `isNull`/`isNotNull`, `isEmpty`/`isNullOrEmpty`/`like`, string transforms (`toUpperCase`, `trim`, `substring`, `indexOf`, `replace`, `concat`, `length`), `Math.floor/ceil/round/abs`, literal `startsWith`/`endsWith`/`contains` (regex metacharacters escaped), and bound collection membership (`includes`/`has`) with total null semantics.
- User values travel as `$literal` (including `$`-prefixed strings); bound snapshots freeze at composition. Partial-object predicates validate scalar values at composition; computed member access and unsupported operators reject before commands with a `materialize with toArray() first` local-evaluation alternative.

## Joins, aggregates, cursors

- Same-database same-context inner and left joins use `$lookup` with a composed inner pipeline: global inner filters/order/window apply before the correlated equality, `$unwind` (preserve empties) plus explicit null shaping serves left joins. Join keys require declared scalar schemas on both sides; missing keys normalize to `null`. Cross-database joins route through the existing opt-in resolver boundary; remote transfer is never advertised.
- Grouped `count/sum/avg/min/max` plus `HAVING` lower to `$group` plus post-group `$match`; `count/sum/avg/min/max` terminals and `minBy`/`maxBy`/`any`/`all`/`first`/`single`/`elementAt` use bounded probes (one aggregate command where applicable). `count()` on an empty window returns `0`; other empty terminals throw the shared `InvalidOperationException`.
- Numeric terminals convert only safely representable results (`Long`/`Decimal128` beyond `Number.MAX_SAFE_INTEGER` reject instead of rounding). Optional `codecs` decode post-read and never affect query semantics.
- Set operations, `distinct`, by-key operations, `groupJoin`, nested collection flat-maps, `defaultIfEmpty`, arbitrary folds, and sequence generation reject explicitly — no unsupported operator silently downloads documents for local evaluation.
