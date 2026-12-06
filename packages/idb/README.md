# @linq.ts/idb (private)

Browser-first IndexedDB provider for `linq.ts`: the same `QuerySource` surface as in-memory/Knex, over one object store.

```ts
import 'fake-indexeddb/auto' // Node tests only; browsers ship indexedDB natively
import { IndexedDbProvider } from '@linq.ts/idb'

const provider = new IndexedDbProvider({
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
