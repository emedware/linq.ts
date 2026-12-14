---
title: "LINQ query syntax in TypeScript: meet linq.ts"
published: false
description: "Write LINQ-style queries in TypeScript, compile them to fluent calls with automatic imports, and query collections or SQL."
tags: typescript, javascript, sql, opensource
---

If you have used LINQ in C#, you probably know the appeal: filtering, joining, grouping, and projecting data all fit into one query vocabulary.

JavaScript already has excellent array methods. I use them too. But once a transformation involves joins, grouping, pagination, or a database, I want a query that I can build in steps and execute when I need the result.

That's the idea behind **linq.ts**: LINQ-style query syntax and a composable fluent API for TypeScript, with in-memory execution and data-store providers.

One of its strongest features is **the `lq` DSL**: write `from`, `where`, `join`, and `select` inside a tagged template. A compiler turns that syntax into fluent calls for both sync and async queries. In sync mode, it also automatically imports the memory features the query needs.

Let's look at the fluent foundation, then the DSL and its compiler, before moving to SQLite.

## Start with an array

Install the core package:

```sh
npm install @linq.ts/core
```

Here's a complete in-memory example:

```ts
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-order'

const users = [
  { id: 1, name: 'Alice', age: 30 },
  { id: 2, name: 'Bob', age: 22 },
  { id: 3, name: 'Cara', age: 27 },
]

const names = from(users)
  .where((u) => u.age > 25)
  .orderBy((u) => u.age)
  .select((u) => u.name)
  .toArray()

console.log(names)
// ['Cara', 'Alice']
```

The synchronous entry point returns ordinary values: no `await` needed. The ordering import enables the in-memory ordering operators.

For this small example, `filter`, `sort`, and `map` would work well too. The reason to reach for a query library becomes clearer as the operations grow: joins, grouping, set operations, and aggregates can use the same fluent vocabulary.

One detail already matters here: **execution is deferred**. `where`, `orderBy`, and `select` build the query; `toArray()` consumes it. Other terminal operations, such as `first()` and `count()`, consume queries too.

Deferred doesn't mean every operation streams. Sorting needs to collect its input before it can return ordered rows. And querying a one-shot generator doesn't make it replayable.

## Build a query in steps

Queries don't have to be one long expression. Continuing with the array above:

```ts
const adults = from(users).where((u) => u.age >= 18)

const firstPage = adults
  .orderBy((u) => u.age)
  .take(2)
  .select((u) => ({ name: u.name, age: u.age }))

console.log(firstPage.toArray())
// [{ name: 'Bob', age: 22 }, { name: 'Cara', age: 27 }]
```

That separation is useful when a base query is shared and callers add their own ordering, filters, or pagination.

## Write the query with the `lq` DSL

The fluent API is also the foundation for a query language. Let's use its compiled workflow: configure the compiler once, declare the tag for TypeScript, then write queries without importing a runtime `lq` function.

### Set up compilation first

For example, with Rollup:

```sh
npm install @linq.ts/lq
npm install --save-dev rollup @rollup/plugin-typescript typescript tslib unplugin magic-string
```

```js
// rollup.config.mjs
import typescript from '@rollup/plugin-typescript'
import { lqPlugin } from '@linq.ts/lq/plugin'

export default {
  input: 'src/main.ts',
  output: { file: 'dist/main.js', format: 'es' },
  plugins: [
    lqPlugin({ mode: 'compile', flavor: 'sync' }),
    typescript(),
  ],
}
```

The `lq` transform runs before TypeScript compilation. Add a declaration included by your TypeScript project:

```ts
// src/lq-global.d.ts
import type { SyncLqTag } from '@linq.ts/lq/sync-types'

declare global {
  const lq: SyncLqTag
}
```

This declaration supplies the tag's type. The build plugin replaces the tagged templates with executable query calls, so no runtime `lq` value or import is needed.

### Write a query; let the compiler supply the imports

Using the original `users` array:

```ts
const queryNames = lq<string>`from u in ${users}
  where u.age > ${25}
  orderby u.age
  select u.name
`.toArray()

console.log(queryNames)
// ['Cara', 'Alice'] — an ordinary array, no await
```

The query reads in data-flow order: introduce a source, filter it, order it, and choose the output. `${users}` passes the actual collection into the query; `${25}` supplies an expression value.

The compiler transforms it like this:

```text
lq DSL → fluent verbs (.where(...), .orderBy(...), .select(...))
       + required imports
```

In sync mode, it emits the synchronous source helper and method chain, plus the memory-feature imports required by those operations. Here, `orderby` brings in `@linq.ts/core/mem-order`. A query using only filtering and projection doesn't need that ordering import. Existing imports are deduplicated.

### Joins and grouping without nested callbacks

With the same sync compilation setup, joins and grouping need no manual feature imports either. Named range variables keep the sources easy to follow:

```ts
const people = [
  { name: 'Alice', departmentId: 1 },
  { name: 'Bob', departmentId: 2 },
  { name: 'Cara', departmentId: 1 },
]
const departments = [
  { id: 1, name: 'Engineering' },
  { id: 2, name: 'Design' },
]

const joined = lq<{ name: string; department: string }>`from p in ${people}
  join d in ${departments} on p.departmentId equals d.id
  select { name: p.name, department: d.name }
`

const departmentCounts = lq<{ department: string; count: number }>`from row in ${joined}
  group row by row.department into g
  select { department: g.key, count: g.count() }
`.toArray()

console.log(departmentCounts)
// [{ department: 'Engineering', count: 2 },
//  { department: 'Design', count: 1 }]
```

`p` and `d` keep both sides of the join visible. Then `group ... into g` introduces a group for the next projection. Both queries remain deferred until the final `toArray()` consumes them.

The language also supports `let`, additional `from` clauses for nested collections, left joins, and `select ... into` continuations. Receiver shorthand such as `select p.{ name, department: d.name }` copies `p.name` while allowing fields from another source.

### Compilation also works for async queries

The compiler supports **both sync and async queries**. Use `flavor: 'async'` (the default) for the async query surface, including database providers, and declare the global tag with `LqTag` from `@linq.ts/lq` instead of `SyncLqTag`. Async terminals such as `toArray()` then require `await`.

Both modes compile the DSL to fluent calls and validate the query language during the build. With this compile-only setup, the parser and desugaring code stay out of the application bundle.

Automatic **memory-feature imports** are specific to sync compilation. Async compilation stays provider-neutral: database providers supply their own operations, while async in-memory code needs explicit memory-feature imports.

There is editor support too: a VS Code extension and TypeScript server plugin provide highlighting and query diagnostics. The DSL has its own validated expression language; a result type such as `lq<string>` describes the output rather than proving every expression inside the template is valid TypeScript.

The DSL lowers to the same query operations as the fluent API, so provider capabilities still determine what can execute.

### An alternative without a build plugin

The package also exports a runtime tag, `import lq from '@linq.ts/lq'`, for projects that don't use compilation. That path parses templates at runtime, uses async terminals, and requires explicit memory-feature imports for in-memory queries. The compiled examples above use the plugin and ambient declaration throughout.

## Move the query to SQLite

For SQL, linq.ts uses a Knex provider. Add it and the SQLite driver:

```sh
npm install @linq.ts/knex knex sqlite3
```

This example creates a temporary database, seeds three rows, and runs the same filter/order/project sequence:

```ts
import knex from 'knex'
import { KnexStore } from '@linq.ts/knex'

interface User {
  id: number
  name: string
  age: number
}

const db = knex({
  client: 'sqlite3',
  connection: { filename: ':memory:' },
  useNullAsDefault: true,
})

try {
  await db.schema.createTable('users', (table) => {
    table.integer('id').primary()
    table.string('name')
    table.integer('age')
  })

  await db('users').insert([
    { id: 1, name: 'Alice', age: 30 },
    { id: 2, name: 'Bob', age: 22 },
    { id: 3, name: 'Cara', age: 27 },
  ])

  const store = new KnexStore(db)
  const minAge = 25

  const query = store.from<User>('users')
    .bind({ minAge })
    .where((u) => u.age > minAge)
    .orderBy((u) => u.age)
    .select((u) => ({ name: u.name, age: u.age }))

  console.log(query.toSQL()) // { sql, bindings }; no execution

  console.log(await query.toArray())
  // [{ name: 'Cara', age: 27 }, { name: 'Alice', age: 30 }]
} finally {
  await db.destroy()
}
```

The filtering, ordering, and projection in this query execute in the database. The provider translates the supported lambda expressions into parameterized SQL.

Notice `.bind({ minAge })`. A SQL provider can't read a JavaScript closure the way an in-memory callback can. Explicit binding supplies the external value for translation.

Also notice the two separate steps at the end: inspect the SQL, then execute it. I want to be able to see what a query will send to the database before fetching its rows.

The TypeScript `User` interface describes the expected row shape; it doesn't create or validate the database schema. That's why table creation is explicit in the example.

## Where the abstraction has limits

A shared API still has to respect the execution target.

An in-memory callback can execute JavaScript directly. A SQL predicate has to fit the provider's supported expression language. Calling an arbitrary application function inside a SQL predicate won't automatically turn it into SQL.

Capabilities also differ between providers. For example, the Knex provider rejects joins against in-memory rows. Mixed SQL/in-memory set operations can involve client-side materialization, so you shouldn't assume every combination stays in the database.

You can explicitly materialize with `toArray()` and continue in memory when appropriate. For large datasets, that boundary deserves a deliberate decision.

The project also includes writes and transactions, plus providers for IndexedDB and Google Sheets. Those are topics for a separate walkthrough; arrays and SQLite are enough to try the query model locally.

## Try it

If you're familiar with LINQ, try expressing a join or grouped report with `lq`. For synchronous collection code, try compile mode and inspect the generated verbs and automatic imports.

If SQL is your main interest, try the SQLite example and inspect `toSQL()` before executing it.

- [Source code on GitHub](https://github.com/emedware/linq.ts)
- [Documentation](https://linq-ts.emedware.dev/)

Which would you find more useful in your TypeScript code: the fluent API or the query-comprehension syntax?
