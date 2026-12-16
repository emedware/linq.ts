<p align="center">
  <img src="https://linq-ts.emedware.dev/favicon.svg" width="96" height="96" alt="linq.ts logo" />
</p>

# @linq.ts/core

[![npm version](https://img.shields.io/npm/v/@linq.ts/core.svg)](https://www.npmjs.com/package/@linq.ts/core)
[![npm downloads](https://img.shields.io/npm/dm/@linq.ts/core.svg)](https://www.npmjs.com/package/@linq.ts/core)
[![Support on Ko-fi](https://img.shields.io/badge/Support-Ko--fi-ff5e5b?style=for-the-badge&logo=kofi&logoColor=white)](https://ko-fi.com/emedware)

> 📚 [Documentation](https://linq-ts.emedware.dev/)

Provider-neutral LINQ surface: composable `Queryable` / `SyncQueryable` queries plus
write commands, with an in-memory provider. SQL providers build on this (see `@linq.ts/knex`).

New here? Two consumer paths: **arrays/Sets** (`/collections` docs: quickstart,
cookbook, semantics, imports) and **data stores** (`/data-stores` docs).
`lq` is optional sugar in both. Agent skills ship here: `skills/collection-recipes`
and `skills/data-store-queries` (valid name/description front-matter, local
references included; discover manually — no automatic host installation is claimed).

For arrays and Sets, use the synchronous entry point — results are ordinary values:

```ts
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-order'
import '@linq.ts/core/mem-aggregate'

const users = [
  { name: 'Alice', age: 22 },
  { name: 'Bob', age: 30 },
  { name: 'David', age: 40 },
]

const rows = from(users)
  .where((u) => u.age > 25)
  .orderBy((u) => u.age)
  .select((u) => ({ name: u.name, age: u.age }))
  .toArray()

const total = from(users).sum((u) => u.age) // 92
const first = from(users).first((u) => u.name === 'Alice') // { name: 'Alice', age: 22 }
```

## What lives where

| File | What it does |
|---|---|
| `src/query.ts` | `Queryable` (async terminals) / `SyncQueryable` (sync terminals) shared shape incl. flavor-preserving sequence ops (`reverse`/`append`/`prepend`/`skipWhile`/`takeWhile`/`skipLast`/`takeLast`/`chunk`/`zip`/`selectMany`), third-party implementers must add every method or an `unsupportedSequence(op, provider)` rejection stub, `IterableRoot` guard, `stableKey` value-equality, `Ordering` / `compareBy`, `*OrDefaultImpl` helpers, error helpers. |
| `src/mem-linq.ts` | In-memory roots: `from()` / `range()` / `repeat()` / `empty()`, `DirectQueryable`, `MemQueryable`. Deferred: ops append to a pipeline, terminals pull. One-shot generators stream once (C# parity, no memoization). |
| `src/mem.ts` | Writable memory roots: `MemTable` (live `Entry[] \| Set<Entry>`), `MemStore`, staged `MemTransaction` (commit swaps copies in place). Sync flavor: `SyncMemTable` / `SyncMemStore` (`Async=false` instantiation — same matching/clone/plan/guard logic, sync `mergeFrom`/`deleteFrom` materialization edge rejecting async sources). |
| `src/cud.ts` | Write commands: `insert` / `update` / `delete` / `deleteFrom` / `upsert` / `mergeFrom`, `Match` / `Patch`, `AExecutor<Handle, Async>` / `Transaction` (deprecated `CUD` alias) + `assertWriteAllowed`. `Await<Async, T>` selects promise vs plain; `WriteTarget<Entry, Handle, Async>` selects the query flavor. |
| `src/write-only.ts` | Deferred write commands: `WriteOnlyQueryable` (single execution, count/rows result modes, `await`-as-count, snapshot detachment via `cloneSnapshot`), sync `SyncWriteOnlyQueryable` (same state machine, sync terminals, non-thenable, `writeOptionsSync`), read-source guards (`isWriteOnlyQueryable` / `assertReadableQueryable` / `WRITE_ONLY_QUERYABLE` marker). |
| `src/direct-crud.ts` | `cud-engine` mixin: `directCrud(provider)` wraps `from()` roots with `DirectWrites` (`insert/update/delete/deleteFrom/upsert/mergeFrom` + `*Get`), `DirectProvider` view type. |
| `src/utils.ts` | `mapObject`. |
| `src/parse.ts` + `src/nodes.ts` + `src/lx-types.ts` | Lambda → IR: `where(u => …)` / `select` / `join` / `groupBy` compile via `acorn` to `DbValue` (`DbVariable` columns, `DbAtom` literals, `DbOperator` ops). Full operator catalog in `src/operations.ts`. |
| `src/index.ts` | **End-user entry** (`@linq.ts/core`): mem access (`from()` mem overload — writable for object collections, `MemStore`, read-only roots) + `Queryable` shapes + write command *types*. Ships the plain provider only; compose with `./direct` in userland for root methods. No `parse`/`acorn`. |
| `src/provide.ts` | **Provider entry** (`@linq.ts/core/provide`): everything a library (knex, EF-light) needs — shapes, parsing (`parse`/`acorn`), engines, mem. Import path for providers. |
| `src/direct.ts` | **Write-engine entry** (`@linq.ts/core/direct`): one engine today — `directCrud` + `DirectWrites` + `DirectProvider` + write command types. Future engines (entity-framework-light) add `./<engine>` siblings. Engines import no provider; compose in userland: `directCrud(provider)`. |

## Sync vs async

* Sequence operators (`reverse`, `append`, `prepend`, `skipWhile`,
  `takeWhile`, `skipLast`, `takeLast`, `chunk`, `zip`, `selectMany`) are
  shared by both flavors and preserve it through composition: sync
  terminals stay plain, async terminals return promises (writable
  memory roots included — await them). They run over iteration order
  (Set insertion order; `append`/`prepend` keep duplicates and never
  mutate the source); nine are gated by the `mem-sequence` plugin
  (`selectMany` is base). Remote providers reject unsupported ones
  explicitly (`op() is not supported on <Provider>: materialize with
  toArray() first…`) without fetching; ordered `reverse()` stays native.
* `Queryable` — async terminals (`toArray()`, `first()`, …). `for await` streams
  row-by-row (cursor on remote providers).
* `IterableRoot` — any non-string iterable (`Array`, `Set`, generator, `SyncQueryable`).
  Strings are rejected (chars vs row ambiguity): `split`/`spread` first.

## Set semantics

`union` / `intersect` / `except` (+ `*By` keyed variants), `concat`, `distinct`,
`sequenceEqual` use value-equality (`stableKey`, sorted-key JSON) — not reference equality.
`unionBy`/`intersectBy`/`exceptBy` keep the first row per key (C# `IntersectBy`/`ExceptBy` parity).

## Sync writes (in-memory)

```ts
import { from } from '@linq.ts/core/sync'

const rows = [
  { id: 1, name: 'a', age: 11 },
  { id: 2, name: 'b', age: 9 },
]
const users = from(rows) // SyncMemTable: writable for object collections
users.update({ id: 1 }, { age: 12 }) // => 1, synchronously; live array patched
users.deleteFrom([{ id: 2 }], (t, s) => t.id === s.id)
users.mergeFrom([{ id: 3, name: 'c', age: 7 }], (t, s) => t.id === s.id, {
  whenMatched: (_t, s) => ({ age: s.age }),
  whenNotMatched: (s) => ({ ...s }),
})
```

`core/sync` `from()` over an object collection (`Entry[] | Set<Entry>`) yields
a sync table with sync verbs (`insert`/`update`/`delete`/`deleteFrom`/`upsert`/
`mergeFrom` + `*Get` returning plain counts/snapshots). Any other non-string
iterable yields a read-only `SyncQueryable`. Matching, defined-patch,
clone, plan, and guard logic is shared with async (no `Sync*` runner copies);
only `mergeFrom`/`deleteFrom` materialization differs (sync `toArray`,
rejecting async sources before mutation). `SyncWriteOnlyQueryable`
implements the same single-execution count/rows state machine synchronously
and is deliberately non-thenable. `writeOptionsSync()` configures pending
sync commands sharing `normalizeWriteOptions`.

## Writes (CUD)

```ts
// target is a writable root: MemStore.from(rows), Knex table wrapper, ...
await provider.execute(target, { kind: 'insert', rows: [{ id: 5, name: 'Eve' }] })
await provider.execute(target, { kind: 'update', match: { department: 'HR' }, patch: { age: 26 } })
await provider.execute(target, { kind: 'delete', match: (u) => u.age < 18 })
await provider.execute(target, {
  kind: 'upsert', match: { id: 1 }, insert: { id: 1, name: 'A' }, patch: { name: 'A2' },
})
// deleteFrom: remove exactly the source-matched targets (idempotent duplicates);
await provider.execute(target, {
  kind: 'deleteFrom', source: from(gone),
  match: (t, s) => t.id === s.id,
})
// mergeFrom: pair source rows with target rows 1:1, else throw before mutating
await provider.execute(target, {
  kind: 'mergeFrom', source: from(incoming),
  match: (t, s) => t.id === s.id,
  whenMatched: (t, s) => ({ age: s.age }),
  whenNotMatched: (s) => ({ ...s }),
})
await provider.executeReturning(target, cmd) // same, returns affected snapshots
```

`WriteOnlyQueryable` (from `@linq.ts/core`) is a lazy single-execution command
source implementing `Queryable`: predicate-less `count()` selects count mode,
`toArray()` selects rows mode, and `await` counts. The first terminal starts the
one underlying execution; concurrent consumers share it, and the outcome
(success, affected snapshots, or failure) is retained for later consumers on the
same instance. Rows-mode snapshots are detached per consumer — mutating returned
rows never corrupts the cache. Count mode captures no snapshots, so `toArray()`
after `count()` rejects; construct a new instance for another intentional run.
All other `Queryable` members (`first`, `where`, iteration, aggregates, …)
reject without executing. Write-only queryables are rejected at every read/source
ingestion boundary — materialize `await cmd.toArray()` explicitly to reuse rows.

`update`/`delete` with an empty object `match` (`{}`) select the whole table and throw
unless you pass `allowFullTable: true`. `expected: 'one'` rejects 0 or 2+ matches.
Snapshots are cloned (`structuredClone`) so stored / staged / returned rows never alias.

## Write-only queryables: read-source guard checklist

`WriteOnlyQueryable` instances execute once via `count()`/`toArray()`/`await`
and must never flow into another query as input data. Every source-consuming
boundary guards with `assertReadableQueryable(value, op)` from `@linq.ts/core`
(or `./write-only` inside core) — marker-probed via `isWriteOnlyQueryable`, never
`instanceof`, so provider wrappers forward the marker and bundles cooperate.

Guard placement rules:

* **Static inputs at composition time**, before structural `Queryable`
  detection, iterable probes, or empty-source short circuits: `from()`,
  `join`/`groupJoin` inners, set-op `other` sides (`concat`/`union`/`intersect`/
  `except` + `*By`), `zip`, `sequenceEqual`/`contains` comparisons, and CUD
  `mergeFrom` / `deleteFrom` sources.
* **Callback-produced sources when yielded**, before consumption:
  `selectMany` selector results (checked lazily at pull, when the callback runs).
* **Deferred closures** (`fromRowsClient` on Knex, `{ rows: () => … }` /
  `{ inner: () => … }` ops on IndexedDB) guard at composition so the closure is
  never built; the shared choke points (`Knex toRows`, idb `materializeOther`/
  `materializeOtherSync`) also guard at pull time.
* **Completed write sources stay ineligible** — the marker persists after
  execution; cached rows never feed another query. Callers reuse explicit
  materialized arrays (`await cmd.toArray()`) instead.
* **Ordering**: guards run before any SQL compilation, store read, or
  `toArray()` on the candidate — a write source is never executed by rejection.

Future providers (including the planned Google Sheets adapter) MUST import the
same guard before fetching/reading another source, keep normal capability
failures unchanged, and cover each ingestion path above with a focused
non-execution regression (assert the write-specific error + zero executions).

## Direct named transactions

```ts
import { directCrud } from '@linq.ts/core/direct'

const db = directCrud(MemStore.instance)
const users = db.from(userRows)
const audit = db.from(auditRows)

// named targets keep entry types; reads observe staged writes, commit persists both
await db.transaction({ users, audit }, async ({ users, audit }) => {
  await users.insert([{ id: 2, name: 'Bo' }])
  await audit.insert([{ id: 1, event: 'hire' }])
  return await users.count() // resolves after commit
})
// a throw rolls everything back, escaped roots reject after settlement
```

Knex: `const dbq = directCrud(new KnexStore(db)); const users = dbq.table<User>('users')`
— same `transaction({ users, audit }, …)` shape, reads and writes on one connection.
IndexedDB: `const dbq = directCrud(provider); const users = dbq.store<User>('users')`.
`transaction()` exists only when the provider supports declared-target scoped
transactions (`beginScopedTransaction`: memory, Knex); IndexedDB exposes scoped reads via `query(target)` on its transaction.

## Direct write-target dispatch (LQ CUD)

```ts
import { directCrud, getWriteBinding, requireWriteBinding } from '@linq.ts/core/direct'
import { writeOptions } from '@linq.ts/core'

const binding = getWriteBinding(users)! // undefined for raw/read-only roots
await binding.execute({ kind: 'update', match: { id: 1 }, patch: { gifts: 2 } })
await binding.executeReturning({ kind: 'insert', rows: [{ id: 3, gifts: 0 }] })
binding.supportsReturning() // preflight: false where returning is unavailable
```

Target capability requirements (task 3.3):

* **Writability**: targets must be direct-engine roots — `from()` object
  collections (memory), `table(name)` (Knex), `store(name)` (IndexedDB) —
  created through `directCrud(provider)`. Raw provider roots, plain arrays,
  derived queries, and read-only roots carry no binding and
  `requireWriteBinding` rejects them before any mutation.
* **Ownership**: the binding's `owner` matches the bound root's owner.
  Foreign roots (another executor) reject; transaction-scoped roots validate
  against the composed view and dispatch through the live transaction, so
  scoped reads/writes roll back together.
* **Returning preflight**: `binding.supportsReturning()` mirrors the
  executor's `supportsWriteReturning()` (memory/IndexedDB true; Knex per
  normalized dialect via `client.dialect ?? client.config.client`). LQ `toArray`
  preflights it before evaluating sources so unsupported modes fail without mutation.
* **Options**: `writeOptions(cmd, { expected, allowFullTable, extra })`
  configures pending write-only commands synchronously (unknown fields reject;
  late configuration after execution starts rejects). `extra` carries
  provider/version fields for the `add-versioned-cud` change; executors merge
  pending options into dispatched `insert/update/delete` commands. Predicate-free
  `update/delete` still build the empty object match so existing
  full-table guards run — a predicate never implies `allowFullTable`.
* **Future engines**: EFL (`add-efl-engine`, not yet implemented) may publish a
  compatible binding only when it defines the command/result lifecycle; until
  then its sets reject unsupported direct CUD syntax without bypassing tracking
  or `saveChanges`. Third-party bindings that lack the full shape fail
  explicitly via `requireWriteBinding`.

## Diagnostics

* Throwing vs `OrDefault`: `first` / `single` / `last` / `elementAt` throw
  `InvalidOperationException`; `firstOrDefault` / `singleOrDefault` / `lastOrDefault` /
  `elementAtOrDefault` return `dft ?? null` (`single*` rethrows on more-than-one).
* Element errors: `Sequence contains no elements (first|single|last)`,
  `Sequence contains more than one element (single)`, `Index N is out of range (elementAt)`.
* `unsupported(op)` — provider stub marker: `… is not supported by this provider: materialize with toArray() first`.

* Optional `@linq.ts/core/cache-sync` entry: serializable store-sync contracts
  (descriptors, opaque cursors, pull/push outcomes, conflicts, retention,
  identity/FK ordering and remapping). Not imported by the default bundle.
* Optional `@linq.ts/core/cache-http` entry (browser/Node fetch): generic
  injected-fetch push/pull client (`createFetchCacheTransport`) over the
  `cache-sync` protocol — no provider, driver, or server modules in its graph.
* Optional `@linq.ts/core/durable-batches` entry: provider-neutral durable
  client batch executor — persist an immutable submission before dispatch,
  recover uncertain outcomes via negotiated replay, apply acknowledgements
  transactionally (`prepared` -> `possibly-sent` ->
  `acknowledged-awaiting-application` -> `completed`). Credentials are
  resolved fresh at execution time and never persisted. IndexedDB storage
  lives in `@linq.ts/idb/durable-batches`.
* Optional `@linq.ts/core/cache-http-server` entry (server): framework-neutral
  HTTP handlers (`createCacheHttpHandlers` / `handleCacheHttpRequest`) over any
  `CacheSyncTransport`. Keep it out of browser bundles; providers re-export it
  from their canonical `cache-server` entries (e.g. `@linq.ts/knex/cache-server`).
