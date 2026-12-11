import assert from 'node:assert/strict'
import knex from 'knex'
import { KnexStore } from '@linq.ts/knex'

const db = knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
try {
  await db.schema.createTable('users', t => { t.integer('id').primary(); t.string('name'); t.integer('age') })
  await db('users').insert([{ id: 1, name: 'Alice', age: 30 }])
  const store = new KnexStore(db)
  const users = store.table('users')
  const quoted = "O'Brien; DROP TABLE users;--"
  await users.insert([{ id: 2, name: quoted, age: 40 }])
  const query = users.bind({ quoted }).where(u => u.name === quoted).select(u => u.name)
  const plan = query.toSQL()
  assert(!plan.sql.includes(quoted))
  assert(plan.bindings.includes(quoted))
  assert.deepEqual(await query.toArray(), [quoted])
  await store.transaction({ users }, async ({ users }) => {
    await users.update({ id: 1 }, { age: 31 })
  })
  assert.equal((await users.where({ id: 1 }).first()).age, 31)
  const sentinel = new Error('rollback')
  await assert.rejects(store.transaction({ users }, async ({ users }) => {
    await users.insert([{ id: 3, name: 'Rollback', age: 20 }])
    throw sentinel
  }), e => e === sentinel)
  assert.deepEqual(await users.orderBy(u => u.id).select(u => u.id).toArray(), [1, 2])
  console.log('knex: packed provider parameter binding, writes, commit and rollback ok')
} finally {
  await db.destroy()
}
