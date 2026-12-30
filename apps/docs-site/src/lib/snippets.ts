/**
 * Source of truth for every highlighted code block on the docs-site.
 *
 * Each entry: `{ code, lang }`. `scripts/highlight-code.mjs` imports this
 * file, runs shiki at build time, and writes `snippets.gen.ts` with the
 * highlighted HTML. Pages render via `<Code snippet={codeHtml.key} />`.
 *
 * Dual-path consumer guides: the `collections-*` / `recipe-*` /
 * `datastore-*` / `semantics-*` / `imports-*` entries mirror executable
 * modules in `examples/` 1:1 (see `scripts/check-docs.mjs` drift checks).
 * Edit the example first, run the example, then copy the body here.
 */
export interface SnippetSource {
	code: string
	lang: 'ts' | 'js' | 'bash' | 'json' | 'sql'
}

export const snippets: Record<string, SnippetSource> = {
	'collections-quickstart': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'

interface User {
  id: number
  name: string
  age: number
}

const users: User[] = [
  { id: 1, name: 'Alice', age: 30 },
  { id: 2, name: 'Bob', age: 22 },
  { id: 3, name: 'Cara', age: 27 },
]

const names: string[] = from(users)
  .where((u) => u.age > 25)
  .select((u) => u.name)
  .toArray()
// ['Alice', 'Cara']`,
	},
	'recipe-dedup': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-set' // side-effect only: enables distinctBy

const users = [
  { id: 1, email: 'a@example.com' },
  { id: 2, email: 'a@example.com' },
  { id: 3, email: 'b@example.com' },
]

const unique = from(users)
  .distinctBy((u) => u.email)
  .toArray()
// [{ id: 1, email: 'a@example.com' }, { id: 3, email: 'b@example.com' }]`,
	},
	'recipe-dedup-native': {
		lang: 'ts',
		code: `// native equivalent: same first-per-key rule, no library
const seen = new Set<unknown>()
const unique: typeof users = []
for (const u of users) {
  if (seen.has(u.email)) continue
  seen.add(u.email)
  unique.push(u)
}
// [{ id: 1, email: 'a@example.com' }, { id: 3, email: 'b@example.com' }]`,
	},
	'recipe-join': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-join' // side-effect only: enables join/groupJoin

const users = [
  { id: 1, name: 'Alice', deptId: 10 },
  { id: 2, name: 'Bob', deptId: 20 },
]
const departments = [
  { id: 10, name: 'HR' },
  { id: 20, name: 'IT' },
]

const rows = from(users)
  .join(
    departments,
    (u) => u.deptId,
    (d) => d.id,
    (u, d) => ({ user: u.name, dept: d.name }),
  )
  .toArray()
// [{ user: 'Alice', dept: 'HR' }, { user: 'Bob', dept: 'IT' }]`,
	},
	'recipe-group': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-group' // side-effect only: enables groupBy
import '@linq.ts/core/mem-aggregate' // side-effect only: enables average

const users = [
  { name: 'Alice', department: 'HR', age: 30 },
  { name: 'Bob', department: 'IT', age: 22 },
  { name: 'Cara', department: 'HR', age: 26 },
]

const byDept = from(users)
  .groupBy(
    (u) => u.department,
    (dept, rows) => ({ dept, n: rows.count(), avg: rows.average((u) => u.age) }),
  )
  .toArray()
  .sort((a, b) => (a.dept < b.dept ? -1 : 1))
// [{ dept: 'HR', n: 2, avg: 28 }, { dept: 'IT', n: 1, avg: 22 }]`,
	},
	'recipe-reconcile': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-merge' // side-effect only: enables mergeFrom

// MUTATES: patches the live staff array in place
const staff = [
  { id: 1, active: false },
  { id: 2, active: false },
]
const source = from([
  { id: 1, active: true },
  { id: 3, active: true },
])

const affected = from(staff).mergeFrom(source, (t, s) => t.id === s.id, {
  whenMatched: (_t, s) => ({ active: s.active }),
  whenNotMatched: (s) => ({ ...s }),
})
// affected === 2; staff gains { id: 3, active: true }, id 2 stays put`,
	},
	'recipe-flatten': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-sequence' // side-effect only: enables selectMany

const customers = [
  { name: 'Ada', tags: ['a', 'b'] },
  { name: 'Bo', tags: [] },
  { name: 'Cy', tags: ['c'] },
]

const flat = from(customers)
  .selectMany((c) => c.tags.map((tag) => ({ name: c.name, tag })))
  .toArray()
// [{ name: 'Ada', tag: 'a' }, { name: 'Ada', tag: 'b' }, { name: 'Cy', tag: 'c' }]`,
	},
	'recipe-flatten-native': {
		lang: 'ts',
		code: `// native equivalent: identical rows via flatMap
const flat = customers.flatMap((c) => c.tags.map((tag) => ({ name: c.name, tag })))
// [{ name: 'Ada', tag: 'a' }, { name: 'Ada', tag: 'b' }, { name: 'Cy', tag: 'c' }]`,
	},
	'recipe-paging': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-order' // side-effect only: enables orderBy

const users = [
  { id: 1, age: 30 },
  { id: 2, age: 22 },
  { id: 3, age: 27 },
  { id: 4, age: 25 },
]

// order first — paging without orderBy is nondeterministic
const page = from(users)
  .orderBy((u) => u.age)
  .skip(1)
  .take(2)
  .toArray()
// [{ id: 4, age: 25 }, { id: 3, age: 27 }]`,
	},
	'semantics-laziness': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'

let executed = false
const q = from([1, 2, 3]).where((n) => {
  executed = true
  return n > 1
})
// executed === false: composing runs nothing
q.toArray()
// executed === true: the terminal pulls the pipeline`,
	},
	'semantics-generator': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'

function* gen(): Generator<number> {
  yield 1
  yield 2
  yield 3
}

const q = from(gen()).where((n) => n > 1)
q.toArray() // [2, 3] — consumes the generator
q.toArray() // [] — one-shot: recreate the source to repeat
from(gen()).where((n) => n > 1).toArray() // [2, 3] again`,
	},
	'semantics-equality': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-set' // enables distinct

// value equality: same shape compares equal, not same reference
from([{ a: 1 }, { a: 1 }, { a: 2 }])
  .distinct()
  .toArray()
// [{ a: 1 }, { a: 2 }] — a native Set would keep all three`,
	},
	'imports-base': {
		lang: 'ts',
		code: `// base sync queries: no plugin import needed
import { from } from '@linq.ts/core/sync'

const names = from(users).where((u) => u.age > 25).select((u) => u.name).toArray()`,
	},
	'imports-narrow': {
		lang: 'ts',
		code: `// one additive import per optional family (whole app, side-effect only)
import '@linq.ts/core/mem-order' // orderBy/thenBy
import '@linq.ts/core/mem-set' // distinct/union/intersect/except (+By)
import '@linq.ts/core/mem-group' // groupBy/countBy/aggregateBy/toLookup
import '@linq.ts/core/mem-join' // local join/groupJoin
import '@linq.ts/core/mem-aggregate' // sum/avg/min/max/aggregate
import '@linq.ts/core/mem-sequence' // concat + sequence ops (reverse/append/prepend/skipWhile/takeWhile/skipLast/takeLast/chunk/zip); selectMany is base
// writes: mem-insert / mem-update / mem-delete / mem-merge (+Get twins)
// without its family, the op throws naming the exact import — before reading anything`,
	},
	'imports-full': {
		lang: 'ts',
		code: `// full memory umbrella: every family at once, no API values
import '@linq.ts/core/mem'
// keep join-across separate: only when joining across connections`,
	},
	'imports-syncread': {
		lang: 'ts',
		code: `// read-only sync root for compiled lq reads (no table verbs)
import { from } from '@linq.ts/core/sync-read'

const rows = from(users).where((u) => u.age > 25).toArray()`,
	},
	'imports-async': {
		lang: 'ts',
		code: `// async in-memory roots: same operators, promise terminals
import { from } from '@linq.ts/core'

const names = await from(users)
  .where((u) => u.age > 25)
  .select((u) => u.name)
  .toArray()`,
	},
	'imports-lq': {
		lang: 'ts',
		code: `// lq stays optional in both paths: global tag (compiled), no import — never for small apps
// uncompiled runtime only: import { lq } from '@linq.ts/lq'

const rows = lq\`
  from u in \${users}
  where u.age > 25
  select u.name
\`.toArray()
// compiled: add lqPlugin({ mode: 'compile' }) — see the lq-build skill`,
	},
	'datastore-quickstart': {
		lang: 'ts',
		code: `import knex from 'knex'
import { KnexStore } from '@linq.ts/knex'

const db = knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
const store = new KnexStore(db)
await db.schema.createTable('users', (t) => {
  t.increments('id')
  t.string('name')
  t.integer('age')
})

// quoted binding (? placeholder), inspect before executing
const minAge = 25
const bound = store.from<User>('users').bind({ minAge }).where((u) => u.age > 1)
const plan = store.from<User>('users').where((u) => u.age > 25).toQueryPlan()
// [{ sql: 'select * from \`users\` where \`age\` > ?', bindings: [25] }]

// commit one insert, roll back another
const users = store.table<User>('users')
await store.execute(users, { kind: 'insert', rows: [{ name: 'Alice', age: 30 }] })
const trx = await store.beginTransaction()
await trx.execute(users, { kind: 'insert', rows: [{ name: 'Bo', age: 41 }] })
await trx.commit()
const trx2 = await store.beginTransaction()
await trx2.execute(users, { kind: 'insert', rows: [{ name: 'Zed', age: 99 }] })
await trx2.rollback()

const rows = await store
  .from<User>('users')
  .where((u) => u.age > 25)
  .orderBy((u) => u.age)
  .select((u) => ({ name: u.name }))
  .toArray()
// [{ name: 'Alice' }, { name: 'Bo' }]
await db.destroy()`,
	},
	'datastore-inspect': {
		lang: 'ts',
		code: `// deferred: composition and inspection execute zero statements
const q = store.from<User>('users').where((u) => u.age > 25).take(10)
q.toSQL() // { sql, bindings } — quoted values, no query executed
q.toQueryPlan() // [{ sql, bindings }] — single statement today
await q.toArray() // executes exactly one statement`,
	},
	'datastore-unsupported': {
		lang: 'ts',
		code: `// unsupported expressions reject explicitly at composition — never partial rows
store.from<User>('users').where((u) => /^A/i.test(u.name)) // throws: unsupported RegExp
// provider rule of thumb: key/column comparisons lower to SQL;
// method calls and non-indexed shapes filter client-side or reject —
// check the provider guide before assuming pushdown`,
	},
	'home-install': {
		lang: 'bash',
		code: `npm install @linq.ts/core
npm install @linq.ts/lq      # comprehension DSL (optional)
npm install @linq.ts/knex    # SQL provider (knex peer)
npm install @linq.ts/idb      # IndexedDB provider (browser)`,
	},
	'install-library': {
		lang: 'bash',
		code: `npm install @linq.ts/core
npm install @linq.ts/lq        # lq\`...\` comprehensions (optional)
npm install @linq.ts/knex      # SQL via knex
npm install @linq.ts/idb       # IndexedDB in the browser`,
	},
	'home-dev': {
		lang: 'bash',
		code: `git clone https://github.com/emedware/linq.ts
cd linq.ts
pnpm install && pnpm build
pnpm --filter docs-site dev  # docs at http://localhost:5274`,
	},
	'quickstart-mem': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-order' // side-effect only: enables orderBy/thenBy

// users is an array (or Set) of rows — from() wraps it in a Queryable
const names = from(users)
	.where((u) => u.age > 25)
	.orderBy((u) => u.age)
	.select((u) => u.name)
	.toArray()
// ['Bob', 'David']`,
	},
	'memory-plugins': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core'
// from above is the shared memory root factory (query roots + tables).
// The side-effect module '@linq.ts/core/mem' below is different:
// no values exported — importing it only installs every family.

// base API needs no opt-in: from/range/repeat/empty, iteration,
// where/select/selectMany, skip/take, bind, element terminals,
// any/all/contains/sequenceEqual, count/longCount,
// toArray/toList/toDictionary/toHashSet, cast/ofType
// normal query entries: from from '@linq.ts/core',
// from from '@linq.ts/core/sync' (sync flavor)
import '@linq.ts/core/mem-order' // orderBy/thenBy/order
import '@linq.ts/core/mem-set' // distinct/union/intersect/except (+By)
import '@linq.ts/core/mem-group' // groupBy/countBy/aggregateBy/toLookup
import '@linq.ts/core/mem-join' // local join/groupJoin
import '@linq.ts/core/mem-aggregate' // sum/avg/min/max/minBy/maxBy/aggregate
import '@linq.ts/core/mem-sequence' // concat/append/reverse/skipWhile/chunk/zip/...
import '@linq.ts/core/mem-insert' // insert/insertGet
import '@linq.ts/core/mem-update' // update/updateGet
import '@linq.ts/core/mem-delete' // delete/deleteGet
import '@linq.ts/core/mem-merge' // upsert/mergeFrom/deleteFrom (+Get twins)
// deleteFrom lives in mem-merge, not mem-delete
import '@linq.ts/core/mem-transaction' // async memory transactions
import '@linq.ts/core/mem' // umbrella: every family above, no API values
// join-across stays separate: memory-to-remote joins still need it

// each import is side-effect-only: it installs the family for the app,
// enables roots built before the import, and never exports query values.
// without its family, the op throws naming the exact import, before
// reading (reads) or mutating (writes) anything.`,
	},
	'quickstart-sql': {
		lang: 'ts',
		code: `import knex from 'knex'
import { KnexStore } from '@linq.ts/knex'

const db = knex({ client: 'sqlite3', connection: { filename: ':memory:' } })
const store = new KnexStore(db)

// same shape, compiled to parameterized SQL
const rows = await store
	.from<User>('users')
	.where((u) => u.age > 25)
	.select((u) => ({ name: u.name, age: u.age }))
	.toArray()`,
	},
	'quickstart-lq': {
		lang: 'ts',
		code: `// comprehension DSL desugars to where/select/orderBy — lq is a global (compiled), no import
const rows = lq<User>\`
	from u in \${users}
	where u.age > 25
	orderby u.age
	select u.name
\`.toArray()`,
	},
	'quickstart-page': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-order' // side-effect only: enables orderBy

// paging stays on the query — mem slices, SQL adds LIMIT/OFFSET
const page = from(users)
	.where((u) => u.department === 'IT')
	.orderBy((u) => u.age)
	.skip(10)
	.take(10)
	.select((u) => ({ name: u.name, age: u.age }))
	.toArray()`,
	},
	'quickstart-deferred': {
		lang: 'ts',
		code: `const q = store.from<User>('users').where((u) => u.age > 25).take(10)
q.toSQL() // { sql, bindings } -- no query executed
await q.toArray() // executes
for await (const row of q) { /* cursor streaming, no full buffering */ }`,
	},
	'core-filter': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'

const adults = from(users)
	.where((u) => u.age >= 18)
	.toArray()

const firstAlice = from(users).first((u) => u.name === 'Alice')
const maybe = from(users).firstOrDefault((u) => u.age > 99) // null, no throw

const hasAdmins = from(users).any((u) => u.role === 'admin')`,
	},
	'core-filter-partial': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'

// every unary predicate takes a callback or a partial object
const itAdults = from(users)
	.where({ department: 'IT', age: 30 })
	.toArray()

// undefined fields are ignored; null matches only null;
// {} (or undefined-only) matches every row
const noManager = from(users).where({ managerId: null }).toArray()
const everyone = from(users).where({}).toArray()

// first / single / last (+ OrDefault) take the same form
const ada = from(users).first({ name: 'Ada' })
const one = from(users).single({ id: 2 }) // throws on 0 or 2+ rows
const fallback = from(users).firstOrDefault({ name: 'Zed' }, { id: -1, name: '?' })

// any / all / count / longCount too — same matching on every provider
const active = from(users).count({ active: true })
const allIt = from(users).all({ department: 'IT' })

// the object is snapshotted when composed: later mutation is ignored
const ex = { department: 'HR' }
const q = from(users).where(ex)
ex.department = 'IT'
q.toArray() // still HR rows`,
	},
	'core-filter-bind': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'

// bind maps names to snapshotted scalars or scalar collections
const k = 5
const adults = from(users).bind({ k }).where((u) => u.age >= k).toArray()

// arrays and Sets snapshot too: later mutation is ignored
let ids: unknown = [1, 2]
const q = from(users).bind({ ids: ids as number[] })
;(ids as number[]).push(3)
q.where((u) => (ids as unknown as number[]).includes(u.id)).toArray() // still [1, 2]

// collections accept one non-null type plus null; sparse arrays,
// undefined elements, non-finite numbers, and nested values throw at bind
from(users).bind({ ids: [1, 'a'] }) // throws: mixed scalar types`,
	},
	'core-filter-membership': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'

// Inline membership translates directly to SQL IN; no binding needed.
from(users).where((u) => [1, 2, 3].includes(u.id)).toArray()
from(users).select((u) => ({ id: u.id, hit: [1, 2, 3].includes(u.id) })).toArray()
from(users).where((u) => ![1, 2, 3].includes(u.id)).toArray()

// Bind only when referencing an external collection by name.
const ids = [1, 2]
const tags = new Set(['a'])
const q = from(users).bind({ ids, tags })
q.where((u) => ids.includes(u.id)).toArray()
q.where((u) => tags.has(u.tag)).toArray()

// Empty membership is false; null matches only explicit null.
from(users).where((u) => ([] as number[]).includes(u.id)).toArray() // []
from(users).where((u) => [1, null].includes(u.managerId)).toArray()`,
	},
	'core-filter-sync': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-sequence' // side-effect only: enables skipWhile/takeWhile

// shared sequence helpers (both flavors; in-memory + grouped inners) take partials too — sync terminals stay plain
const top2 = from(users)
	.takeWhile({ active: true })
	.toArray()

const rest = from(users)
	.skipWhile({ active: true })
	.toArray()`,
	},
	'core-filter-sql': {
		lang: 'ts',
		code: `// same calls, parameterized SQL — composition runs zero queries
const q = store
	.from<User>('users')
	.where({ department: 'IT', age: 30 })
	.take(10)
q.toSQL() // select * from \`users\` where ... — no query executed
await q.toArray() // executes

// structured values (objects/arrays) reject explicitly at composition
store.from<User>('users').where({ tags: ['a'] } as never) // throws

// all() treats SQL NULL as a counterexample, like local matching
await store.from<Staff>('staff').all({ managerId: 1 }) // false when a NULL row exists`,
	},
	'core-filter-idb': {
		lang: 'ts',
		code: `// same calls in the browser; equality on the keyPath (or an
// index field) lowers to IDBKeyRange, the rest filters client-side
const rows = await store
	.from<User>('users')
	.where({ id: 3 })
	.toArray()
// -> store cursor with IDBKeyRange.only(3)

// wheres after a projection (or join/groupBy) match the NEW shape
const labels = await provider
	.from<User>('users')
	.select((u) => ({ label: u.department }))
	.where({ label: 'HR' })
	.toArray()

// take(n) stops the cursor early only when no residual filter or
// skip stands between the cursor and the take
for await (const u of provider.from<User>('users').take(5)) {
	/* ... */
}`,
	},
	'core-projection': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-set' // side-effect only: enables distinct/distinctBy

const names = from(users)
	.select((u) => u.name)
	.toArray()

const cards = from(users)
	.select((u) => ({ name: u.name, age: u.age }))
	.toArray()

// value-equality: distinct compares by stableKey, not reference
const uniqEmails = from(users).select((u) => u.email).distinct().toArray()`,
	},
	'core-ordering': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-order' // side-effect only: enables orderBy/thenBy

const page = from(users)
	.orderBy((u) => u.age)
	.thenByDescending((u) => u.name)
	.skip(10)
	.take(10)
	.toArray()`,
	},
	'core-join': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-join' // side-effect only: enables local join/groupJoin

const rows = from(users)
	.join(
		departments, // array or Set: pass it directly, no from() needed
		(u) => u.deptId,
		(d) => d.id,
		(u, d) => ({ user: u.name, dept: d.name }),
	)
	.toArray()`,
	},
	'core-join-left': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-join' // side-effect only: enables local join/groupJoin

// left join: unmatched outers survive with a null inner
const rows = from(users)
	.join(
		departments, // array or Set: pass it directly, no from() needed
		(u) => u.deptId,
		(d) => d.id,
		(u, d) => ({ user: u.name, dept: d?.name ?? null }),
		'left',
	)
	.toArray()
// [{ user: 'Alice', dept: 'IT' }, { user: 'Bob', dept: null }]`,
	},
	'core-join-across': {
		lang: 'ts',
		code: `// cross-source join: same join() call, independent reads + explicit transfer opt-in
import '@linq.ts/core/join-across' // one additive import enables the runner
import { configureJoinAcross } from '@linq.ts/core/join-across'

configureJoinAcross({ allowTransfer: true }) // global default; per-store/per-join can narrow

// array + remote, either orientation; remote + remote works too
const rows = await from([{ id: 1, dept: 'HR' }])
	.join(
		hrDepts, // Knex queryable on its own connection
		(u) => u.dept,
		(d) => d.name,
		(u, d) => ({ id: u.id, dept: d?.name ?? null }),
		{ knownInnerSize: 1 }, // 5th arg: bare 'inner' | 'left' or this options box
	)
	.toArray()

// composite keys and an extra range condition push down as one
// bound inline relation where supported, else evaluate locally
const senior = await from(staff)
	.join(
		bands, // [{ dept, minAge }]
		(u) => [u.age, u.dept],
		(b) => [b.minAge, b.dept],
		(u, b) => u.name,
		{ mode: 'inner', allowTransfer: true, match: (u, b) => (u as any).age >= (b as any).minAge },
	)
	.toArray()`,
	},
	'core-join-transparent': {
		lang: 'ts',
		code: `// transparent cross-context join: same call shape, policy layered
// global -> store -> per-join; strategy chosen at first terminal
import '@linq.ts/core/join-across' // one additive import enables the runner
import { configureJoinAcross } from '@linq.ts/core/join-across'

configureJoinAcross({ allowTransfer: true }) // global default; store.joinAcrossPolicy overrides per store

const rows = await users
	.join(
		hrDepts, // Knex queryable on another connection
		(u) => u.deptId,
		(d) => d.id,
		(u, d) => ({ user: u.name, dept: d?.name ?? null }),
		{ mode: 'left', knownInnerSize: 3 } // per-join box: mode + sizes + match live here
	)
	.toArray()`,
	},
	'core-setops': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-set' // side-effect only: union/intersect/except/distinct
import '@linq.ts/core/mem-sequence' // side-effect only: concat

// sync throughout: terminals return values directly, no await
const hires = from(itStaff).union(hrStaff).toArray() // dedups
const both = from(itStaff).intersect(managers).toArray()
const onlyIt = from(itStaff).except(managers).toArray()
const all = from(itStaff).concat(hrStaff).toArray() // keeps duplicates
const uniq = from(emails).distinct().toArray()

// pairwise, order-sensitive — returns a boolean, not rows
const same = from([1, 2]).sequenceEqual([1, 2]) // true`,
	},
	'core-setops-by': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-set' // side-effect only: enables *By variants

// keyed: first row per key wins, no custom comparer —
// case-insensitive matching belongs in the key (u.email.toLowerCase())
const byEmail = from(users).distinctBy((u) => u.email).toArray()
const hiresByEmail = from(itStaff).unionBy(hrStaff, (u) => u.email).toArray()
const bothByEmail = from(itStaff).intersectBy(managers, (u) => u.email).toArray()
const onlyItByEmail = from(itStaff).exceptBy(managers, (u) => u.email).toArray()`,
	},
	'core-agg': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-aggregate' // side-effect only: enables reductions

const headcount = from(users).count()
const totalAge = from(users).sum((u) => u.age)`,
	},
	'core-agg-group': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-group' // side-effect only: enables groupBy
import '@linq.ts/core/mem-aggregate' // side-effect only: enables average

const byDept = from(users)
	.groupBy((u) => u.department)
	.select((g) => ({ dept: g.key, n: g.count(), avg: g.average((u) => u.age) }))
	.toArray()`,
	},
	'core-agg-sql': {
		lang: 'sql',
		code: `select \`department\`, count(*) as \`n\`, avg(\`age\`) as \`avg\` from \`users\` group by \`department\``,
	},
	'view-watch': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-update'
import { watch } from '@linq.ts/core/watch'

const users = [
  { id: 1, name: 'Ada', age: 36 },
  { id: 2, name: 'Bo', age: 24 },
]
const table = from(users)
const query = table.where((u) => u.age >= 18).select((u) => ({ id: u.id, name: u.name }))

// Compose first, then watch the final query; watch() executes no query.
const observed = watch(query, { key: (r) => r.id })

const rows = observed.toArray()          // toArray()
const list = observed.toList()          // toList()
const set = observed.toHashSet()        // toHashSet()
const byId = observed.toDictionary((r) => r.id)   // toDictionary()
const byName = observed.toLookup((r) => r.name)   // toLookup()

observed.changed() // exact check against the last acknowledged snapshot
observed.changes() // { changed, added, removed, updated } by unique key
// All five materializers share the same full ordered baseline, even when
// toHashSet/toDictionary/toLookup discard duplicates or ordering.`,
	},
	'view-subscribe': {
		lang: 'ts',
		code: `// Exact subscription: independent delivery state per subscriber.
const seen: string[][] = []
const unsubscribe = observed.subscribe(
  (rows) => seen.push(rows.map((r) => r.name)),
  (error) => console.error(error),
)

// Signals coalesce per microtask; while a subscriber is busy a signal queues
// one follow-up evaluation. Comparing with the subscriber's last delivered
// snapshot preserves unread differences instead of skipping intermediate edits.
observed.subscribeDirty(() => console.log('dirty hint'))
observed.invalidate() // explicit invalidation
unsubscribe()
observed.dispose() // tears down source subscriptions and host hooks`,
	},
	'view-memory': {
		lang: 'ts',
		code: `// Plain Array and Set roots provide local-writes coverage only.
// Library writes (insert/update/delete/mergeFrom/deleteFrom and transaction
// commits) publish after the visible mutation; rollbacks do not signal.

// Direct in-place edits are not observable: dirty stays false,
// but changed() still compares against the last acknowledged snapshot.
users[0].name = 'Edited directly'
console.log(observed.dirty)   // false — no signal for raw mutation
console.log(observed.changed()) // true — exact check detects the edit
observed.invalidate() // explicit invalidation for hosts and direct edits`,
	},
	'view-cache': {
		lang: 'ts',
		code: `import { watch } from '@linq.ts/core/watch'
import { startAutoSync } from '@linq.ts/idb/cache-auto'

// Cached tables track cache+table dependencies. local writes, pull,
// reconciliation, resetPartition and setPOV publish after rows become visible.
const observed = watch(cache.from<User>('users'))

// Remote event -> auto-sync flow: a host hint triggers sync; the exact view
// (and keyed changes()) updates only after the pull commits a visible change.
let signal!: () => void
const sync = startAutoSync(cache, {
  subscribeInvalidations: (s) => {
    signal = s
    return () => {}
  },
})
signal() // host pushes an invalidation after the remote commit is readable
await sync.whenIdle()

// Cross-tab limitation: another tab's write is observed only after this
// store pulls/reconciles (its host hint or polling triggers that), not from
// the other tab's in-memory signal alone. Host reconnect gaps should signal().`,
	},
	'view-coverage': {
		lang: 'ts',
		code: `const observed = watch(query, {
  subscribeInvalidations: (signal) => {
    // host/provider events: call signal after an external commit is queryable;
    // a reconnect gap also calls signal to force a refresh.
    return () => {} // teardown runs on dispose()
  },
})

console.log(observed.coverage)
// {
//   dependencies: [{ kind, table?, sources, complete, reason? }],
//   sources: ['local-writes', 'provider-events', 'host-signals', 'manual'],
//   complete: boolean,
//   gaps: string[] // opaque inputs are marked incomplete with a reason
// }
// Plain arrays report local-writes + manual only; cached tables report
// local-writes + provider-events; host-signals appears when the hook is set.`,
	},
	'verb-setup': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core'

// every from() root is a table (queryable + native write verbs), no composition step
const staff = from(users) // users: User[] (or Set<User>)`,
	},
	'verb-insert': {
		lang: 'ts',
		code: `await staff.insert([{ name: 'Eve', age: 30 }])
const added = await staff.insertGet([{ name: 'Ada', age: 36 }])`,
	},
	'verb-update': {
		lang: 'ts',
		code: `await staff.update({ department: 'HR' }, { age: 26 })
await staff.updateGet((u) => u.age < 18, { age: 18 }, { expected: 'one' })`,
	},
	'verb-delete': {
		lang: 'ts',
		code: `await staff.delete((u) => u.age < 18)
const removed = await staff.deleteGet({ name: 'Ada' })`,
	},
	'verb-delete-from': {
		lang: 'ts',
		code: `// leavers: any iterable of source rows — an array works, or another provider's query
await staff.deleteFrom(leavers, (t, s) => t.id === s.id)
const removed = await staff.deleteFromGet(leavers, (t, s) => t.id === s.id)`,
	},
	'verb-upsert': {
		lang: 'ts',
		code: `await staff.upsert({ id: 1 }, { id: 1, name: 'A' }, { name: 'A2' })`,
	},
	'verb-merge': {
		lang: 'ts',
		code: `// incoming: any iterable of source rows — an array works, or another provider's query
await staff.mergeFrom(newHires, (t, s) => t.id === s.id, {
	whenMatched: (t, s) => ({ hired: true }),
	whenNotMatched: (s) => ({ ...s, hired: true }),
})`,
	},
	'sync-writes': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-insert'
import '@linq.ts/core/mem-update'
import '@linq.ts/core/mem-merge' // upsert/mergeFrom/deleteFrom

const users = from(rows) // object array => SyncMemTable shell (sync verbs)
users.update({ id: 1 }, { age: 12 }) // => 1, no promise; live array patched
users.deleteFrom(from([{ id: 2 }]), (t, s) => t.id === s.id)
users.mergeFrom(from(newHires), (t, s) => t.id === s.id, {
	whenMatched: (t, s) => ({ hired: true }),
	whenNotMatched: (s) => ({ ...s, hired: true }),
})`,
	},
	'versus-linq-partial': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core/sync'

// C#: users.Where(u => u.Age = 30 && u.Department == "IT")
// linq.ts: the same lambda — or a partial object, no lambda at all
const page = from(users)
	.where({ department: 'IT', age: 30 })
	.toArray()

// undefined fields are ignored; null matches only null;
// {} matches every row
const noManager = from(users).where({ managerId: null }).toArray()`,
	},
	'versus-linq-cud': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core'

const staff = from(users) // every root is a table

// update + delete take the same predicate forms as where:
// lambdas or partial objects
await staff.update({ department: 'HR' }, { active: true })
await staff.delete({ age: 0 })

// source-driven variants move rows between tables —
// no LINQ equivalent, one command per provider
// (write sources stay queryables — Wrap with from() when needed)
await staff.mergeFrom(from(leavers), (t, s) => t.id === s.id, {
	whenMatched: (t, s) => ({ active: false }),
	whenNotMatched: (s) => ({ ...s, active: true }),
})
await staff.deleteFrom(from(leavers), (t, s) => t.id === s.id)`,
	},
	'versus-linq-cud-lq': {
		lang: 'ts',
		code: `// the same commands as comprehension heads —
// operation-first, same guards, same result modes
// (lq is a global — compiled, no import; write targets stay queryable roots)
await lq\`
	update u in \${staff}
	where u.active
	select { active: false }\`.count()

await lq\`
	delete u in \${staff}
	from s in \${leavers}
	on u.id equals s.id\`.count()`,
	},
	'versus-linq-receiver': {
		lang: 'ts',
		code: `// C# anonymous type: select new { u.Id, u.Name }
// lq receiver projection: bare fields copy from u, explicit
// entries compute or rename — joined variables stay in scope
// (lq is a global — compiled, no import)
const slim = lq\`
	from u in \${users}
	select u.{ id, name }\`.toArray()

const joined = lq\`
	from u in \${users}
	join d in depts on u.deptId equals d.id
	select u.{ id, department: d.name }\`.toArray()`,
	},
	'provider-read': {
		lang: 'ts',
		code: `import type { Queryable } from '@linq.ts/core/provide'
import { MemQueryable } from '@linq.ts/core/provide'

// reads: implement Queryable directly — no base class.
// Defer what you can (push where/select into the backend);
// fall back to MemQueryable for the rest.
class CsvQueryable<Entry extends object> implements Queryable<Entry> {
	constructor(private readonly inner: Queryable<Entry>) {}
	where(p: Predicate<Entry>) { return this.clone(this.inner.where(p)) }
	select<R>(s: (e: Entry) => R) { return csvWrap(this.inner.select(s)) }
	// Unsupported shared sequence ops (append/chunk/zip/…) throw via
	// unsupportedSequence(op, 'Csv') — never fetch implicitly.
	// ... every other operator delegates or pushes down;
	// terminals (toArray/first/count/...) run inner and map rows
}

// shared helpers, not inheritance: parse lambdas + partials,
// reuse the *OrDefaultImpl fallbacks
import { firstOrDefaultImpl, parsePredicate } from '@linq.ts/core/provide'`,
	},
	'provider-write': {
		lang: 'ts',
		code: `import { AStore, ATable } from '@linq.ts/core/provide'

// writes: extend ATable + AStore — the 14 verbs come free.
// Only doExecute translates the command to the backend.
class CsvTable<Entry extends object> extends ATable<Entry, string> {
	get handle() { return this.file }
	constructor(
		readonly owner: CsvStore,
		private readonly file: string,
	) { super() }
	protected queryable() { return new CsvQueryable(this.readAll()) }
}

class CsvStore extends AStore<string> {
	store<Entry extends object>(file: string) { return new CsvTable<Entry>(this, file) }
	protected async doExecute(target: WriteTarget<object, string>, command: WriteCommand<object>, result: 'count' | 'rows') {
		// switch (command.kind): insert/update/delete/deleteFrom/upsert/mergeFrom
		// + transactions via beginTransaction()
	}
}`,
	},
	'verb-transaction-mem': {
		lang: 'ts',
		code: `// one atomic callback over named roots — reads observe staged writes,
// commit persists both, a throw rolls everything back
await provider.transaction({ users, audit }, async ({ users, audit }) => {
	await users.insert([{ id: 2, name: 'Bo' }])
	await audit.insert([{ id: 1, event: 'hire' }])
	return await users.count()
})`,
	},
	'verb-transaction-knex': {
		lang: 'ts',
		code: `import { KnexStore } from '@linq.ts/knex'

const store = new KnexStore(db)
const users = store.table<User>('users')
const audit = store.table<Audit>('audit')

// same shape as memory — table() roots work as named targets
await store.transaction({ users, audit }, async ({ users, audit }) => {
	await users.insert([{ name: 'Bo', age: 41 }])
	await audit.insert([{ event: 'hire' }])
})`,
	},
	'knex-provider': {
		lang: 'ts',
		code: `import knex from 'knex'
import { KnexStore } from '@linq.ts/knex'

const db = knex({ client: 'sqlite3', connection: { filename: ':memory:' } })
const store = new KnexStore(db)

// lib/db.ts: create once, share everywhere
// lib/db.ts: export const store = new KnexStore(db)
const rows = await store
	.from<User>('users')
	.where((u) => u.age > 25)
	.orderBy((u) => u.age)
	.select((u) => ({ name: u.name, age: u.age }))
	.toArray()`,
	},
	'knex-membership': {
		lang: 'ts',
		code: `// Inline membership: one parameterized statement, no explicit bind.
const selected = await store
	.from<User>('users')
	.where((u) => [25, 30].includes(u.age))
	.toArray()
// -> where (\`age\` IS NOT NULL AND \`age\` IN (?, ?)) with bindings [25, 30]

// Null/negation semantics match JavaScript membership.
await store.from<Staff>('staff')
	.where((u) => ![1, null].includes(u.managerId))
	.toArray()

// Projected flags decode to JavaScript booleans.
await store.from<User>('users')
	.select((u) => ({ name: u.name, hit: [25, 30].includes(u.age) }))
	.toArray()

// [] -> constant false; [null] -> IS NULL.
// Large lists remain subject to the driver's parameter limit.`,
	},
	'knex-sql': {
		lang: 'ts',
		code: `// deferred: inspect without executing (executedQueries stays empty)
const q = provider.from<User>('users').where((u) => u.age > 25).take(10)
q.toSQL() // { sql, bindings }
q.toQueryPlan() // [ { sql, bindings } ] -- single statement today`,
	},
	'knex-stream': {
		lang: 'ts',
		code: `const q = store.from<User>('users').where((u) => u.age > 25).orderBy((u) => u.age)

// cursor streaming: never buffers the full set
for await (const row of q) { /* ... */ }`,
	},
	'lq-syntax': {
		lang: 'ts',
		code: `// lq is a global (compiled) — no import; sync reads return values, no await
const rows = lq\`
	from u in \${users}
	where u.age > minAge
	orderby u.age descending
	select { name: u.name, age: u.age }
\`.toArray()`,
	},
	'lq-receiver': {
		lang: 'ts',
		code: `// receiver shorthand: select u.{ ... } copies fields from u
// without repeating the range variable — lq is a global, no import
const slim = lq\`
	from u in \${users}
	select u.{ id, name: u.name.toLowerCase() }
\`.toArray()
// same as: select { id: u.id, name: u.name.toLowerCase() }

// bare fields copy the receiver; explicit entries keep
// their scope (joined range variables stay readable)
const joined = lq\`
	from u in \${users}
	join d in depts on u.deptId equals d.id
	select u.{ id, department: d.name }
\`.toArray()`,
	},
	'lq-group': {
		lang: 'ts',
		code: `// joins + grouping — lq is a global, no import; sync, no await
const deptCounts = lq\`
	from u in \${users}
	join d in depts on u.deptId equals d.id
	group u by d.name into g
	select { dept: g.key, n: g.count() }
\`.toArray()`,
	},
	'lq-expr': {
		lang: 'ts',
		code: `// string ops, group aggregates, Math helpers all compile — lq is a global, no import
const rows = lq\`
	from u in \${users}
	where u.name.startsWith('A')
	select u.name
\`.toArray()`,
	},
	// source-driven update/delete lower to one command each (mergeFrom/deleteFrom)
	'lq-source-update': {
		lang: 'ts',
		code: `await lq\`
	update u in \${users}
	from s in \${priceUpdates}
	on u.id equals s.id
	where s.price > 0
	select { price: s.price }
\`.count()`,
	},
	'lq-source-delete': {
		lang: 'ts',
		code: `await lq\`
	delete u in \${users}
	from s in \${retiredUsers}
	on u.id equals s.id
	where s.retired
\`.count()`,
	},
	'lq-writes-syntax': {
		lang: 'ts',
		code: `import { from } from '@linq.ts/core'

const users = from(userRows)

// update ... where ... select { patch }: one execution, affected count
// (write targets stay queryable roots; lq is a global, no import)
const renamed = await lq\`
	update u in \${users}
	where u.id === \${id}
	select { name: 'Ada' }
\`.count()

// delete ... where ...: no select; pre-images via toArray()
const removed = await lq\`
	delete u in \${users}
	where u.archived
\`.toArray()

// insert in ... select { record }: constant object, evaluated once
await lq\`
	insert in \${users}
	select { id: \${id}, name: 'Ada' }
\`.count()

// source-driven insert: read + project the source once, then insert
await lq\`
	insert in \${users}
	from s in \${legacyUsers}
	where s.active
	select { id: s.id, name: s.name }
\`.count()`,
	},
	'lq-writes-results': {
		lang: 'ts',
		code: `import { writeOptions } from '@linq.ts/core'

// count()/await share one count-mode execution; toArray() selects rows mode
// (writeOptions comes from the core entry; lq is a global, no import)
const cmd = lq\`
	update u in \${users}
	where u.dept === 'HR'
	select { age: u.age + 1 }
\`
const n = await cmd.count() // or: await cmd — await is count
const same = await cmd.count() // retained result, no second execution

// rows mode caches snapshots; count then serves the cached length
const rows = await lq\`
	delete u in \${users}
	where u.id === \${id}
\`.toArray()

// count-then-toArray rejects (no snapshots captured); use a new command
// ordinary queries stay non-thenable: await returns the query, runs nothing
const q = lq\`
	from u in \${users}
	select u
\`
await q // the query object itself — no execution`,
	},
	'lq-writes-options': {
		lang: 'ts',
		code: `// writeOptions configures the pending command in place (no execution)
// (writeOptions comes from the core entry; lq is a global, no import)
import { writeOptions } from '@linq.ts/core'

// whole-table writes need explicit opt-in — a missing where never implies it
const all = writeOptions(
	lq\`
		delete u in \${users}
	\`,
	{ allowFullTable: true }
)
await all.count()

// expected cardinality + explicit retry on retained failures
const one = writeOptions(
	lq\`
		update u in \${users}
		where u.id === \${id}
		select { age: 34 }
	\`,
	{ expected: 'one' }
)
try {
	await one.count()
} catch {
	const retry = lq\`
		update u in \${users}
		where u.id === \${id}
		select { age: 34 }
	\`
	await retry.count() // new instance = new intentional execution
}

// write-only queryables never feed another query — materialize first
const pending = lq\`
	update u in \${users}
	where u.id === \${id}
	select { age: 34 }
\`
await pending.count().catch(() => 'write-only queryable rejects as a read input')
// reuse explicit rows instead:
const snapshots = await lq\`
	delete u in \${users}
	where u.id === \${id}
\`.toArray()
await lq\`
	from u in \${snapshots}
	select u
\`.toArray()`,
	},
	'lq-plugin': {
		lang: 'ts',
		code: `import { lqPlugin } from '@linq.ts/lq/plugin'

// validate-only (default): fail the build on invalid lq templates
// compile: emit from(...).where(...).select(...) for every
// language-valid read and parser-free direct-verb writes
// (via @linq.ts/lq/emit); language-invalid templates fail the
// build with the shared clause-index diagnostic
export default {
	plugins: [lqPlugin({ mode: 'compile' })],
}`,
	},
	'lq-multi-source': {
		lang: 'ts',
		code: `// second from over a member keeps the outer in scope — lq is a global, no import
const lines = lq\`
	from c in \${customers}
	from o in c.orders
	select { customer: c.name, total: o.total }
\`.toArray()
// same rows as the runtime tag, in both async and sync flavors`,
	},
	'lq-continuation-join': {
		lang: 'ts',
		code: `// join after a select ... into continuation — lq is a global, no import
const rows = lq\`
	from u in \${users}
	select { did: u.deptId } into a
	join d in \${depts} on a.did equals d.id into g
	from d in g.DefaultIfEmpty()
	select { dept: a.did, name: d?.name ?? null }
\`.toArray()
// scalar continuations join the same way: on a equals d.id`,
	},
	'lq-plugin-rollup': {
		lang: 'js',
		code: `import { lqPlugin } from '@linq.ts/lq/plugin'

export default {
	input: 'src/main.ts',
	output: [{ file: 'dist/bundle.js', format: 'es' }],
	// flavor: 'sync' emits constructLqEmitWriteSync + __from (sync entry),
	// so sync bundles never retain the async write class. emit-sync
	// imports SyncWriteOnlyQueryable from the sync entry (no ctor param, no
	// plugin splice); add narrow write-plugin side-effect imports (or the
	// full mem umbrella) once in the app when sync writes must execute
	// (see SKILL.md section 1);
	// read templates emit no write-plugin import and bundle read-only.
	plugins: [lqPlugin({ mode: 'compile', flavor: 'sync' })],
}`,
	},
	'lq-global': {
		lang: 'ts',
		code: `import type { SyncLqTag } from '@linq.ts/lq/sync-types'

declare global {
	const lq: SyncLqTag
}`,
	},
	'lq-sync-insert': {
		lang: 'ts',
		code: `// one compiled lq command: even numbers source Set -> target Set
const source = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ n })))
const targets = new Set()

lq\`insert in \${targets} from e in \${source} where e.n % 2 === 0 select { n: e.n }\``,
	},
	'editors-vscode': {
		lang: 'bash',
		code: `code --install-extension emedware.vscode-lq

# in your project
npm install @linq.ts/lq`,
	},
	'editors-tsplugin': {
		lang: 'json',
		code: `// Optional: pin a custom tag per repo. The VS Code extension
// (emedware.vscode-lq) loads the plugin in-process — for the default
// "lq" tag no tsconfig entry is needed. An explicit tagName here
// still takes precedence over the VSCode lq.tagName setting.
{
	"compilerOptions": {
		"plugins": [{ "name": "lq-editors", "tagName": "lq" }]
	}
}`,
	},
	'idb-provider': {
		lang: 'ts',
		code: `import { IndexedDbStore } from '@linq.ts/idb'

const provider = new IndexedDbStore({
	dbName: 'app-db',
	version: 1,
	stores: {
		users: { keyPath: 'id', indexes: [{ name: 'by-age', keyPath: 'age' }] },
	},
})

// from() starts a read-only root over one store —
// store() starts the writable root for CUD (same store, same handle)
const rows = await provider.from<User>('users').toArray()
const users = provider.store<User>('users')`,
	},
	'idb-query': {
		lang: 'ts',
		code: `// same LINQ surface as in-memory: deferred until the terminal
const rows = await store
	.from<User>('users')
	.where((u) => u.age > 25)
	.orderBy((u) => u.age)
	.select((u) => ({ name: u.name }))
	.toArray()
// [{ name: 'Ada' }] — in-memory parity (stableKey value-equality,
// InvalidOperationException on empty single/first)`,
	},
	'idb-keyrange': {
		lang: 'ts',
		code: `// equality / range on the keyPath or a declared index lowers to IDBKeyRange
await provider.from<User>('users').where((u) => u.id === 3).toArray()
// -> store cursor with IDBKeyRange.only(3)

await provider
	.from<User>('users')
	.where((u) => u.age >= 28 && u.age < 35)
	.toArray()
// -> index cursor on 'by-age' with IDBKeyRange.bound(28, 35)

// anything else (||, method calls, non-indexed fields) scans the
// store and filters client-side — never throws, never partial rows`,
	},
	'idb-stream': {
		lang: 'ts',
		code: `// AsyncIterable: cursor yields one-by-one, no full buffering
for await (const u of provider.from<User>('users').take(5)) {
	/* ... */
}
// take(n) stops the cursor early instead of draining the store`,
	},
	'idb-write': {
		lang: 'ts',
		code: `const users = provider.store<User>('users')

await provider.execute(users, {
	kind: 'insert',
	rows: [{ id: 9, name: 'Ada', age: 36 }],
})
await provider.execute(users, {
	kind: 'update',
	match: { id: 9 },
	patch: { age: 37 },
})
await provider.executeReturning(users, {
	kind: 'delete',
	match: (u) => u.age < 18,
})
// readwrite transactions on the same store; mergeFrom across
// stores rejects explicitly — write per store instead`,
	},

	'cache-sync': {
		lang: 'ts',
		code: `// Server (SQLite or PostgreSQL): install tracking once — idempotent, no business columns change
import { setupCacheTracking, KnexCacheServer } from '@linq.ts/knex/cache-server'
import type { CacheSyncStoreDescriptor } from '@linq.ts/core/cache-sync'

const descriptor: CacheSyncStoreDescriptor = {
	storeId: 'fam', schemaGeneration: 'v1',
	tables: [{ table: 'parents', keyColumns: ['id'], generatedKeyColumn: 'id' }],
}
await setupCacheTracking(knexDb, descriptor)
const server = new KnexCacheServer(knexDb, descriptor, { authGeneration: 'alice' })

// Schedule maintenance from your own server code:
await server.maintain({ retentionEpoch: 0, oldestCursorBoundary: 0, retainOps: 100000 })

// Browser: durable local tables + explicit sync (conflicts stay in RAM until resolved)
import { BrowserCachedStore, cachedDbConfig } from '@linq.ts/idb/cache'

const cache = new BrowserCachedStore(cachedDbConfig('app-cache'), descriptor, {
	pov: 'alice', // UI-selected POV; server auth supplies authority
	transport: server, // or createFetchCacheTransport(url) from '@linq.ts/core/cache-http' (browser client — no Knex import)
})
await cache.pull()
await cache.from<User>('parents').insert([{ id: 0, name: 'offline' }]) // negative temp id assigned
const outcome = await cache.pull() // 'conflicted' -> resolve([...]) before push()
await cache.resolve([{ table: 'parents', key: 1, choice: 'local' }]) // or 'remote' / 'replacement'
await cache.push()`,
	},
	'cache-auto-sync': {
		lang: 'ts',
		code: `// Optional automatic sync: leader-only, single-flight, conflict-barriered.
import { startAutoSync } from '@linq.ts/idb/cache-auto'

const auto = startAutoSync(cache, {
	debounceMs: 250, // coalesce bursts of local writes into one push
	subscribeInvalidations: (signal) => subscribeSse('/changes', signal), // host-owned SSE/WS
})
await auto.whenIdle() // startup sync; reconnect/visibility triggers are built in
const unsubStatus = cache.subscribeStatus((s) => renderSyncBadge(s.pendingCount, s.conflictPending))
await cache.resetPartition() // logout/POV wipe: purges one partition only
console.log(await cache.storageEstimate()) // rejects explicitly where unsupported
auto.stop() // manual pull()/push()/sync() keep working`,
	},
	'durable-batches': {
		lang: 'ts',
		code: `// Durable client batches: crash-after-commit recovery (add-durable-client-batches)
// @linq.ts/core/durable-batches — provider-neutral journal executor; no
// credentials are ever persisted, replay is endpoint-negotiated.
import { createDurableBatchExecutor, DurableBatchRegistry } from '@linq.ts/core/durable-batches'
import { createIdbDurableBatchStorage, durableJournalDbConfig } from '@linq.ts/idb/durable-batches'

const registry = new DurableBatchRegistry()
registry.register({
	operationKind: 'sheets-append', replaySafe: true, // endpoint dedups by requestId
	resolveAuth: () => getFreshToken(), // fresh credentials at execution time
	dispatch: (payload, auth) => appendRows(payload, auth),
})
const executor = createDurableBatchExecutor({
	storage: createIdbDurableBatchStorage(durableJournalDbConfig('app-journal')),
	registry,
})
await executor.prepare({ requestId: 'br-1', operationKind: 'sheets-append', scope: { endpoint: 'sheets:app', storeId: 'app' }, payload: { rows: [[1, 'x']] } })
const outcome = await executor.executeAndApply('br-1', (result) => applyLocally(result))
// On reopen: await executor.recover() — prepared ops resend once, possibly-sent
// ops replay only when replaySafe, otherwise reconciliation-required.`,
	},
	'sheets-setup': {
		lang: 'ts',
		code: `// 1. Sheets UI: headers in row 1, Format > Convert to table, name it Users
// 2. spreadsheetId from the URL; share with a service account or use OAuth
import { GoogleSheetsStore } from '@linq.ts/google-sheets'

const provider = new GoogleSheetsStore(
	{ spreadsheetId: '1Bxi...', keys: [{ tableName: 'Users', keys: ['id'] }] },
	transport // your authenticated SheetsTransport (googleapis/fetch wrapper)
)
await provider.prepareTable('Users')
const rows = await provider.from<User>('Users').where({ active: true }).toArray()`,
	},
	'sheets-provider': {
		lang: 'ts',
		code: `import { GoogleSheetsStore } from '@linq.ts/google-sheets'

const provider = new GoogleSheetsStore(
	{ spreadsheetId, keys: [{ tableName: 'Users', keys: ['id'] }] },
	transport // injected: owns OAuth/service-account auth + token refresh
)
// from() is sync with zero I/O; terminals fetch fresh metadata + values
const q = provider.from<User>('Users').where((u) => u.age > 25).orderBy((u) => u.age)
await q.toArray()`,
	},
	'sheets-query': {
		lang: 'ts',
		code: `// same LINQ surface, evaluated locally after fetch (fresh per terminal)
const rows = await provider
	.from<User>('Users')
	.where({ dept: 'HR' })
	.orderBy((u) => u.age)
	.select((u) => ({ name: u.name }))
	.toArray()
// iteration walks the fetched snapshot — no server cursor
for await (const u of provider.from<User>('Users').take(5)) { /* ... */ }`,
	},
	'sheets-write': {
		lang: 'ts',
		code: `await provider.prepareTable('Users') // explicit, repeatable, preserves foreign metadata
await provider.table<User>('Users').insert([{ id: 3, name: 'Cy' }])
await provider.execute(provider.table<User>('Users'), {
	kind: 'update', match: { id: 1 }, patch: { name: 'Ada' },
})
await provider.executeReturning(provider.table<User>('Users'), {
	kind: 'delete', match: (u) => u.age < 18,
})`,
	},
	'sheets-coordination': {
		lang: 'ts',
		code: `// Coordinated writes: one server authority serializes participating apps.
// Reads stay direct; writes + prepareTable run under the script lock.
import { SheetsCoordinationClient } from '@linq.ts/google-sheets/coordination'
import { CoordinatedGoogleSheetsStore } from '@linq.ts/google-sheets/coordinated-provider'

const coordinator = new SheetsCoordinationClient({
\tspreadsheetId: '1Bxi...',
\ttransport, // your authenticated POST transport to the deployed endpoint
\tsessionLabel: 'team-dashboard',
})
const provider = new CoordinatedGoogleSheetsStore(
\t{ spreadsheetId: '1Bxi...', keys: [{ tableName: 'Users', keys: ['id'] }], coordinator },
\ttransport // direct SheetsTransport for reads
)
await provider.prepareTable('Users') // coordinated, under the lock
// Ordinary verbs/lq — no lock arguments anywhere:
await provider.table<User>('Users').insert([{ id: 3, name: 'Cy' }])
await provider.table<User>('Users').update((u) => u.age > 25, (u) => ({ name: 'Senior' }))
// Durable replay: same requestId never duplicates; query the receipt first.
await coordinator.executeWrite({ tableName: 'Users', keys: ['id'], command: { kind: 'insert', rows: [{ id: 4, name: 'Di' }] }, requestId: 'req-42' })
const receipt = await coordinator.queryReceipt('req-42')`,
	},
	'sheets-coordination-server': {
		lang: 'ts',
		code: `// Deployable Apps Script endpoint (host-owned deployment):
// 1. Apps Script project -> paste server bundle + your transport/batch wiring
// 2. Script Properties: LINQ_COORD_SPREADSHEETS=<ids> (optional LINQ_COORD_TABLES)
// 3. Run setupCoordination(...) once (receipt sheet schema)
// 4. Deploy web app: executeAs USER_DEPLOYING, access MYSELF/DOMAIN
import { createAppsScriptCoordinator, createAppsScriptDoPost } from '@linq.ts/google-sheets/coordination-server'

const coordinator = createAppsScriptCoordinator({ transport, batch })
function doPost(e) { return createAppsScriptDoPost(coordinator)(e) }`,
	},
	'sheets-cache': {
		lang: 'ts',
		code: `// Sheets cache: offline browser tables over a coordinated spreadsheet.
// Server: setupSheetsCache once, then createSheetsCacheRpcHandler(SheetsCacheServer).
import { createSheetsCacheTransport } from '@linq.ts/google-sheets/cache'
import { BrowserCachedStore, cachedDbConfig } from '@linq.ts/idb/cache'

const transport = createSheetsCacheTransport({ transport }) // your authenticated endpoint seam
const cache = new BrowserCachedStore(cachedDbConfig('fam-cache'), descriptor, {
\\tpov: 'alice',
\\ttransport,
\\t// Required: the endpoint advertises participating-apps consistency.
\\tallowParticipatingAppConsistency: true,
})
await cache.pull()
await cache.from<Parent>('Parents').insert([{ id: 0, name: 'offline' }]) // negative temp id
await cache.push() // server allocates a positive key + remaps FK refs in one batch
// Human edits are discovered on the next scan; schedule host maintenance:
await maintainSheetsCache(transportSeam, 'fam')`,
	},
	'sheets-scheduling': {
		lang: 'ts',
		code: `// Quota-aware scheduling: one retry owner per actual Sheets request.
// Scope: a scheduler promises capacity only for participating requests;
// other apps sharing the project/principal still consume the same quota.
import { createSheetsRequestScheduler } from '@linq.ts/google-sheets/scheduling'
import { createFetchSheetsTransport } from '@linq.ts/google-sheets/auth-browser'

const scheduler = createSheetsRequestScheduler({
	quotaKeys: { project: 'my-project', principal: 'service-account' }, // stable, never token-derived
	deadlineMs: 120_000, maxAttempts: 8, backoffBaseMs: 1000, backoffCapMs: 32_000,
})
const transport = createFetchSheetsTransport(getToken, { scheduler })
// Share ONE scheduler across transports/clients to coordinate them:
const rows = await transport.readGridValues(spreadsheetId, range) // promise stays pending through quota waits
// Observe delay without secrets:
scheduler.schedule(() => transport.getSpreadsheetMetadata(spreadsheetId), {
	kind: 'read', operation: 'discover',
	onStatus: (s) => console.log(s.state, s.waitReason, s.nextEligibleAt),
})`,
	},
	'sheets-scheduling-server': {
		lang: 'ts',
		code: `// Server admission (Apps Script / Node hosts): reserve BEFORE the business
// lock; quota waits never hold the lock. Sync handlers return a structured
// quota-deferred response (retryAfterMs + quotaScope) instead of sleeping.
import { AppsScriptSheetsAdmissionStore } from '@linq.ts/google-sheets/coordination-server'

const admission = new AppsScriptSheetsAdmissionStore(
	{
		get: (k) => PropertiesService.getScriptProperties().getProperty(k),
		set: (k, v) => PropertiesService.getScriptProperties().setProperty(k, v),
	},
	undefined,
	{ lock: LockService.getScriptLock() }, // serializes the short ledger reserve across invocations
)
const coordinator = createAppsScriptCoordinator({ transport, batch, admission, admissionCost: 8 })`,
	},
	'sheets-errors': {
		lang: 'ts',
		code: `// blanks -> null; bad cells raise table/column/cell context
// TABLE_NOT_FOUND, INVALID_SCHEMA, DECODING, UNSUPPORTED_COLUMN,
// MISSING_KEY, DUPLICATE_KEY, MISSING_METADATA, KEY_MISMATCH,
// FORMULA_CELL, INDETERMINATE (recover via prepareTable, never re-append)`,
	},
	'sheets-browser-auth': {
		lang: 'ts',
		code: `// Browser login: GIS token client + fetch transport (core stays credential-free)
import { createFetchSheetsTransport, requestGoogleAccessToken } from '@linq.ts/google-sheets/auth-browser'
import { GoogleSheetsStore } from '@linq.ts/google-sheets'

const token = await requestGoogleAccessToken({
	clientId: import.meta.env.VITE_GOOGLE_CLIENT_ID, // authorized origin http://localhost:5274
	// scopes defaults to spreadsheets-only; tokens live in memory only
})
const transport = createFetchSheetsTransport(() => token)
const provider = new GoogleSheetsStore({ spreadsheetId, keys: [{ tableName: 'Users', keys: ['id'] }] }, transport)`,
	},
	'sheets-fixture': {
		lang: 'bash',
		code: `# Dogfood fixture (workspace-excluded; installs packed tarballs like an outsider)
pnpm --filter @linq.ts/google-sheets pack --pack-destination ../../fixtures/sheets-fe/vendor
pnpm --filter @linq.ts/core pack --pack-destination ../../fixtures/sheets-fe/vendor
cd fixtures/sheets-fe && cp .env.example .env && npm install && npm run dev
# open http://localhost:5274 (Client ID origin) with a disposable spreadsheetId`,
	},
	'mongodb-provider': {
		lang: 'ts',
		code: `import { MongoClient } from 'mongodb'
import { MongoProvider } from '@linq.ts/mongodb'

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
  // [{ name: 'Ada', age: 36 }, { name: 'Bo', age: 41 }]

  // caller-owned client: the provider never closes it
  const q = provider.from<User>('users').where((u) => u.age > 25).take(10)
  q.toPipeline() // { collection, stages } — no commands executed
  for await (const row of q) { /* cursor streaming */ }
} finally {
  await client.close()
}`,
	},
	'mongodb-aggregation': {
		lang: 'ts',
		code: `// one aggregation pipeline per terminal — inspect before executing
const q = provider.from<User>('users').where((u) => u.age > 25).take(10)
q.toPipeline() // { collection: 'users', stages: [...] } — BSON-preserving clone
q.toQueryPlan() // [{ collection, stages }] — single plan today

// $lookup with composed inner pipeline; $group + post-group HAVING
const rows = await provider
  .from<User>('users')
  .join(depts, (u) => u.dept, (d) => d.name, (u, d) => ({ user: u.name, dept: d.name }))
  .toArray()`,
	},
	'postgrest-provider': {
		lang: 'ts',
		code: `import { PostgrestProvider } from '@linq.ts/postgrest'

interface User { id: number; name: string; age: number; dept: string }
let token = '…'
const provider = new PostgrestProvider({
  baseUrl: 'https://db.example.com/rest/v1',
  fetch: (url, init) => fetch(url, init), // injected transport — caller-owned
  headers: () => ({ Authorization: 'Bearer ' + token }), // fresh per execution
  pageSize: 100,
  resources: { users: { uniqueKeys: ['id'] } },
})
const rows = await provider
  .from<User>('users')
  .where((u) => u.age > 25)
  .orderBy((u) => u.age)
  .select((u) => ({ name: u.name, age: u.age }))
  .toArray()

// Deferred inspection: no requests, no credentials in the plan.
const q = provider.from<User>('users').where((u) => u.age > 25).skip(5).take(10)
q.toRequestPlan() // { resource, path, query, params, terminal, pagination }
for await (const row of q) { /* streaming stops on break */ }`,
	},
	'postgrest-paging': {
		lang: 'ts',
		code: `// Range-aware complete reads: server-capped pages are traversed, never truncated.
const total = await provider.from<User>('users').skip(2).take(3).count() // exact, window-adjusted
const first = await provider.from<User>('users').orderBy((u) => u.age).first((u) => u.age > 25)
const one = await provider.from<User>('users').where((u) => u.id === 2).single() // probes ≤2 rows
for await (const row of provider.from<User>('users').orderBy((u) => u.id)) { /* … */ }

// Unsupported shapes reject before any request — no repository downloads:
provider.from<User>('users').take(2).where((u) => u.age > 25) // throws: filter after window`,
	},
}
