# Cookbook reference

Executable sources: `apps/docs-site/examples/recipe-*.ts` (fixed inputs, `expected`
snapshots, isolated-process verified). Snippets on `/collections/cookbook` mirror them.

## Deduplicate by key (`examples/recipe-dedup.ts`)

First row per key wins. `mem-set` required.

```ts
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-set'

const unique = from(users).distinctBy((u) => u.email).toArray()
```

Native equivalent (same key rule): track seen keys in a `Set`.

## Join two arrays (`examples/recipe-join.ts`)

Inner join over key selectors. `mem-join` required.

```ts
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-join'

const rows = from(users)
  .join(departments, (u) => u.deptId, (d) => d.id, (u, d) => ({ user: u.name, dept: d.name }))
  .toArray()
```

## Group and aggregate (`examples/recipe-group.ts`)

`mem-group` + `mem-aggregate` required.

```ts
import { from } from '@linq.ts/core/sync'

const byDept = from(users)
  .groupBy((u) => u.department, (dept, rows) => ({ dept, n: rows.count(), avg: rows.average((u) => u.age) }))
  .toArray()
```

## Reconcile records — MUTATES (`examples/recipe-reconcile.ts`)

Patches the live table: matched rows patch, unmatched source rows insert,
unmatched targets stay. `mem-merge` required; the source stays a queryable (wrap with `from()` when needed).

```ts
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-merge'

const source = from(incoming)
const affected = from(staff).mergeFrom(source, (t, s) => t.id === s.id, {
  whenMatched: (_t, s) => ({ active: s.active }),
  whenNotMatched: (s) => ({ ...s }),
})
```

## Flatten nested data (`examples/recipe-flatten.ts`)

`mem-sequence` required. Native equivalent: `flatMap`.

```ts
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-sequence'

const flat = from(customers)
  .selectMany((c) => c.tags.map((tag) => ({ name: c.name, tag })))
  .toArray()
```

## Deterministic paging (`examples/recipe-paging.ts`)

Always `orderBy` before `skip`/`take`. `mem-order` required.

```ts
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-order'

const page = from(users).orderBy((u) => u.age).skip(1).take(2).toArray()
```
