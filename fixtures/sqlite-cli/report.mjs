// Credential-free SQLite report/write consumer (query-execution parity).
// Workspace-excluded: packed @linq.ts/core + @linq.ts/lq from vendor tarballs,
// fixture-private Knex (npm registry) for parameterized SQL + transactions.
// @linq.ts/knex stays private and is never packed, published, or imported here:
// the SQL side runs through the fixture's own Knex handle, the report side
// through the packed memory engine + runtime lq. Both assert fixed values.
import knex from 'knex'
import { mem } from '@linq.ts/core'
import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-aggregate'
import { lq } from '@linq.ts/lq'

const db = knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
const seen = []
db.on('query', (e) => seen.push({ sql: e.sql, bindings: [...(e.bindings ?? [])] }))
const failures = []
function check(name, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  console.log(`${name}: ${a}`)
  if (a !== e) failures.push(`${name} MISMATCH expected ${e} got ${a}`)
}

const quoted = "O'Brien; DROP TABLE users;--"
try {
  await db.schema.createTable('users', (t) => {
    t.integer('id')
    t.string('name')
    t.integer('age')
    t.string('department')
  })
  await db.schema.createTable('departments', (t) => {
    t.integer('id')
    t.string('name')
  })
  await db('users').insert([
    { id: 1, name: 'Alice', age: 30, department: 'HR' },
    { id: 2, name: 'Bob', age: 25, department: 'IT' },
    { id: 3, name: quoted, age: 28, department: 'IT' },
    { id: 4, name: 'Cara', age: 28, department: 'Finance' },
  ])
  await db('departments').insert([{ id: 1, name: 'HR' }, { id: 2, name: 'IT' }])
  seen.length = 0

  const users = mem.from([
    { id: 1, name: 'Alice', age: 30, department: 'HR' },
    { id: 2, name: 'Bob', age: 25, department: 'IT' },
    { id: 3, name: quoted, age: 28, department: 'IT' },
    { id: 4, name: 'Cara', age: 28, department: 'Finance' },
  ])
  check(
    'report',
    await lq`from u in ${users} where u.age >= 28 select { name: u.name, age: u.age }`.toArray(),
    [
      { name: 'Alice', age: 30 },
      { name: quoted, age: 28 },
      { name: 'Cara', age: 28 },
    ]
  )

  seen.length = 0
  const bound = await db('users').where('name', quoted).select('name', 'age')
  check('binding', bound, [{ name: quoted, age: 28 }])
  const last = seen.at(-1)
  console.log(`binding-sql: ${last.sql} ${JSON.stringify(last.bindings)}`)
  if (!last.sql.includes('?') || !last.bindings.includes(quoted)) failures.push('binding NOT parameterized')

  await db.transaction(async (trx) => {
    await trx('users').insert({ id: 9, name: 'Zed', age: 40, department: 'HR' })
  })
  check('commit', (await db('users').select('id').orderBy('id')).map((r) => r.id), [1, 2, 3, 4, 9])

  try {
    await db.transaction(async (trx) => {
      await trx('users').where({ id: 2 }).delete()
      throw new Error('parity-sentinel-rollback')
    })
  } catch (e) {
    if (e.message !== 'parity-sentinel-rollback') throw e
    console.log('rollback: sentinel caught, rows restored')
  }
  check('rollback', (await db('users').select('id').orderBy('id')).map((r) => r.id), [1, 2, 3, 4, 9])
} finally {
  await db.destroy()
}

if (failures.length > 0) {
  for (const f of failures) console.error(`sqlite-cli: FAIL ${f}`)
  process.exit(1)
}
console.log('sqlite-cli: credential-free report/write parity ok')
