// biome-ignore-all lint/suspicious/noConsole: executable example
// Runnable end-to-end browser-cache example against in-memory SQLite.
// Covers: server setup, trigger tracking from raw SQL, bootstrap pull,
// offline insert with negative temp id, push remap, conflict + resolution.
import knex from 'knex'
import '../../../packages/idb/tests/setup'
import type { CacheSyncStoreDescriptor } from '../../../packages/core/src/cache-sync'
import { BrowserCachedStore, cachedDbConfig } from '../../../packages/idb/src/cache-entry'
import { KnexCacheServer, setupCacheTracking } from '../../../packages/knex/src/cache-server-entry'

const descriptor: CacheSyncStoreDescriptor = {
	storeId: 'fam',
	schemaGeneration: 'v1',
	tables: [{ table: 'parents', keyColumns: ['id'], generatedKeyColumn: 'id' }],
}
interface Parent {
	id: number
	name: string
}

const db = knex({ client: 'sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true })
await db.schema.createTable('parents', (t) => {
	t.increments('id')
	t.string('name')
})
await db('parents').insert([{ name: 'P1' }, { name: 'P2' }])
await setupCacheTracking(db, descriptor)
const server = new KnexCacheServer(db, descriptor)

const cache = new BrowserCachedStore(cachedDbConfig(`cache-example-${Date.now()}`), descriptor, {
	pov: 'alice',
	transport: server,
})
console.log('pull:', (await cache.pull()).status)
console.log('rows:', await cache.from<Parent>('parents').toArray())
const ins = await cache.from<Parent>('parents').insertGet([{ id: 0, name: 'offline' }])
console.log('temp id:', ins[0]?.id)
console.log('push:', await cache.push())
console.log('rows after push:', await cache.from<Parent>('parents').toArray())
// Conflict + keep-local resolution
await cache.from<Parent>('parents').update({ id: 1 }, { name: 'local-1' })
await db('parents').where('id', 1).update({ name: 'remote-1' })
const conflicted = await cache.pull()
console.log('conflict:', conflicted.status, conflicted.conflicts[0]?.remoteRow?.name)
await cache.resolve([{ table: 'parents', key: 1, choice: 'local' }])
console.log('push after resolve:', (await cache.push()).status)
console.log('server row 1:', await db('parents').where('id', 1).first())
await db.destroy()
if (ins[0]!.id >= 0) throw new Error('expected negative temp id')
console.log('cache-sync example ok')
