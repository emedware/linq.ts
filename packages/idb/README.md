<p align="center">
  <img src="https://linq-ts.emedware.dev/favicon.svg" width="96" height="96" alt="linq.ts logo" />
</p>

# @linq.ts/idb

[![npm version](https://img.shields.io/npm/v/@linq.ts/idb.svg)](https://www.npmjs.com/package/@linq.ts/idb)
[![npm downloads](https://img.shields.io/npm/dm/@linq.ts/idb.svg)](https://www.npmjs.com/package/@linq.ts/idb)
[![Support on Ko-fi](https://img.shields.io/badge/Support-Ko--fi-ff5e5b?style=for-the-badge&logo=kofi&logoColor=white)](https://ko-fi.com/emedware)

> 📚 [Documentation](https://linq-ts.emedware.dev/)

Browser-first IndexedDB provider for `linq.ts`: the same `Queryable` surface as in-memory/Knex, over one object store.

```ts
import 'fake-indexeddb/auto' // Node tests only; browsers ship indexedDB natively
import { IndexedDbStore } from '@linq.ts/idb'

const provider = new IndexedDbStore({
  dbName: 'app-db',
  version: 1,
  stores: {
    users: { keyPath: 'id', indexes: [{ name: 'by-age', keyPath: 'age' }] },
  },
})

const rows = await provider
  .from<User>('users')
  .where((u) => u.age > 25)
  .orderBy((u) => u.age)
  .select((u) => ({ name: u.name }))
  .toArray()

// key-range pushdown: equality/range on the keyPath or a declared index uses
// IDBKeyRange.only/bound (+ index cursor); everything else filters client-side.
await provider.from<User>('users').where((u) => u.id === 3).toArray() // IDBKeyRange.only(3)

// cursor streaming: never buffers the full set
for await (const u of provider.from<User>('users').take(5)) { /* ... */ }

// writes: store() roots carry the store handle; views stay read-only
const users = provider.store<User>('users')
await provider.execute(users, { kind: 'insert', rows: [{ id: 9, name: 'Ada', age: 36 }] })
await provider.execute(users, { kind: 'update', match: { id: 9 }, patch: { age: 37 } })
await provider.executeReturning(users, { kind: 'delete', match: (u) => u.age < 18 })
```

## Schema declaration

Stores and indexes can only be created in `onupgradeneeded`, so the schema is
declared up front on the provider. Missing stores/indexes fail explicitly at
`from()`/query time, naming the expected schema entry. Bump `version` when
adding stores or indexes.

## Key behaviors

- **Deferred** - every operator clones the op list; no `indexedDB.open` until a
  terminal (`toArray()`, `first()`, `count()`, aggregates, ...). Composing
  without a terminal opens no transaction.
- **Key-range pushdown** - `&&`-conjunctions of `==/>=/>/<=/<` on one keyPath
  or index field lower to `IDBKeyRange` (`only`/`bound`/`lowerBound`/`upperBound`)
  with an index cursor; `||`, method calls, and multi-field ranges fall back
  to a full-store scan + client filter (never throws, never partial rows).
- **Client parity** - after the cursor yields candidates, remaining filters,
  projections, orderings, set ops, joins, and groupings replay through the
  in-memory pipeline with identical `stableKey` / `InvalidOperationException`
  semantics.
- **Streaming** - `Symbol.asyncIterator` yields rows one-by-one; `take(n)`
  stops the cursor early instead of draining the store.
- **Writes** - `insert`/`update`/`patch`/`delete`/`deleteFrom`/`upsert` via
  `readwrite` transactions on the same store (keyPath keys preserved). `mergeFrom`
  and multi-store atomic transactions reject explicitly - write per store instead.
  `deleteFrom` materializes the source first (releasing the target connection while
  it reads), plans the hit-set on clones, then cursor-deletes hits in one
  transaction — idempotent duplicates, `allowFullTable` whole-table guard.
- **No global, no polyfill shipped** - runtime references `globalThis.indexedDB`
  lazily; bare Node throws an explicit error naming `fake-indexeddb`.

## Browser cached store (`@linq.ts/idb/cache`, optional entry)

`BrowserCachedStore` keeps complete tables durably in IndexedDB — partitioned by
store + UI-selected POV (`setPOV`) — and journals coalesced pending writes with
negative temporary IDs and `creationRequestId`s. Ordinary verbs/`lq` writes run
locally via the normalized CUD dispatch (`insert`→`delete` cancels before push).
Synchronization is explicit: `pull()` (staged; conflicts keep candidate cursor +
remote values in RAM only and block push), `resolve([{ table, key, choice }])`
(`remote` | `local` | `replacement`), `push()` (whole-batch; applies canonical
rows and ID/FK mappings atomically, clearing only submitted generations), and
`sync()`. Pushes are durable client batches by default: `push()` journals
the exact request (stable `batchRequestId`, reference cursor, submitted
generations) in IndexedDB before dispatch, so a reload after remote commit
recovers via endpoint replay without duplicating effects; inspect with
`durableSubmission()`, recover with `recoverDurable()`, and reconcile
explicitly with `discardDurableSubmission()` (legacy endpoints without
replay support surface `reconciliation-required`). Opt out with
`durable: { enabled: false }`. Endpoints that advertise
`consistencyScope: 'participating-apps'` (e.g. Google Sheets) require the
explicit opt-in `allowParticipatingAppConsistency: true` before pushes —
conflict exclusion then covers participating application writers only, and
external human edits are observed rather than excluded; without the opt-in
(or when `describe` cannot confirm the scope) `push()` fails closed.
Expired cursors / schema-generation changes trigger a staged full
re-download preserving pending edits. `localStorage` may remember the POV as a
preference; IndexedDB is the source of truth. The browser HTTP client is
`createFetchCacheTransport` from `@linq.ts/core/cache-http` (injected fetch —
no remote provider, driver, or server import); `@linq.ts/idb/cache` imports no
remote provider implementation. Its intentional local dependency is the
cached-table LINQ execution over IndexedDB itself. Cross-tab safety uses Web Locks +
BroadcastChannel (configurable via `coordination`). Observable status comes from
`getStatus(part?)` / `subscribeStatus(listener)` (pending count + write revision,
last outcome/error, conflict-pending, reset-required — pending/cursor/reset derived from
IndexedDB after reload), and
`resetPartition(part?)` purges one partition for logout/POV-wipe; `storageEstimate()`
wraps `navigator.storage.estimate()` and rejects explicitly where unsupported.
Optional automatic synchronization lives in `@linq.ts/idb/cache-auto`:
`startAutoSync(cache, options)` runs startup/reconnect/visibility sync (plus optional
debounced push and interval polling), single-flight and leader-only across tabs,
with RAM exponential backoff and a strict conflict barrier — it never resolves
conflicts implicitly. Shared multi-store native
transactions are also available directly: `runSharedIdbTransaction(config,
stores, fn)` from `@linq.ts/idb/shared`; the provider's `transaction()` stages
across stores and flushes in one native transaction at commit.
