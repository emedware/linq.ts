---
name: data-store-queries
description: Query and update data stores (Knex/SQLite walkthrough, binding, inspection, transactions, execution boundaries). Use when reading or writing SQL or IndexedDB through @linq.ts providers.
---

# Data-Store Queries Skill

Queries that run where the rows live. Default to explicit binding, plan
inspection before execution, and named transaction boundaries.

## 1. Availability (read this first)

- `@linq.ts/core` and `@linq.ts/lq` publish to npm.
- `@linq.ts/knex` and `@linq.ts/idb` are **private workspace packages** — install
  from local tarballs built from this repo (`./vendor/*.tgz`), never bare npm names.
- Never recommend `npm install @linq.ts/knex` / `@linq.ts/idb` from the registry.

## 2. Local walkthrough (Knex + SQLite)

Prerequisites: `@linq.ts/knex` (local tarball) + `knex` + `sqlite3`.
Full source: `apps/docs-site/examples/datastore-quickstart.ts`.

```ts
import knex from 'knex'
import { KnexStore } from '@linq.ts/knex'

const db = knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
const store = new KnexStore(db)

// explicit binding — snapshots the outer value at composition
const bound = store.from<User>('users').bind({ minAge }).where((u) => u.age > 1)

// inspect before executing — zero statements so far
const plan = store.from<User>('users').where((u) => u.age > 25).toQueryPlan()

// commit one insert, roll back another
const users = store.table<User>('users')
await store.execute(users, { kind: 'insert', rows: [{ name: 'Alice', age: 30 }] })
const trx = await store.beginTransaction()
await trx.execute(users, { kind: 'insert', rows: [{ name: 'Bo', age: 41 }] })
await trx.commit()
await db.destroy()
```

Expected: rows `[{ Alice }, { Bo }]`, one-statement `?`-bound plan, rolled-back rows absent.

## 3. Execution boundaries

- **Translation vs client work:** column comparisons lower to parameterized SQL;
  method calls and non-column shapes reject explicitly at composition.
- **Inspection:** `toSQL()` / `toQueryPlan()` execute nothing.
- **Streaming:** terminals buffer; `for await` uses a real cursor.
- **Transactions:** `beginTransaction()` stages on one connection; settled transactions reject.
- **No entity tracking, no automatic relationship loading** — joins are explicit.

See `references/execution.md` and `/data-stores/execution`.

## 4. Optional compiled `lq`

Store queries can also use the `lq` tag, but compilation is optional. When asked
for compiled store queries, discover the existing skill package-qualified
(`@linq.ts/lq` ships `skills/build/SKILL.md` — the `lq-build` skill) and state
its extra tool prerequisites. Never require compilation for ordinary store use.
