// biome-ignore-all lint/suspicious/noConsole: executable example
// Runnable auto-sync end-to-end example against in-memory SQLite.
// Covers: observable status, startup/reconnect sync, debounced push,
// conflict barrier, leader takeover shape, partition reset.
import knex from 'knex'
import '../../../packages/idb/tests/setup'
import type { CacheSyncStoreDescriptor } from '../../../packages/core/src/cache-sync'
import { startAutoSync } from '../../../packages/idb/src/cache-auto-entry'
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
await db('parents').insert([{ name: 'P1' }])
await setupCacheTracking(db, descriptor)
const server = new KnexCacheServer(db, descriptor)

const cache = new BrowserCachedStore(
	cachedDbConfig(`cache-auto-example-${Date.now()}`),
	descriptor,
	{
		pov: 'alice',
		transport: server,
	}
)
const unsub = cache.subscribeStatus((s) =>
	console.log('status:', s.pendingCount, s.lastOutcome, s.conflictPending)
)

const auto = startAutoSync(cache, { debounceMs: 10 })
await auto.whenIdle()
console.log(
	'after startup sync:',
	await cache.from<Parent>('parents').toArray(),
	await cache.getStatus()
)

await cache.from<Parent>('parents').insert([{ id: 0, name: 'auto-pushed' }])
for (let i = 0; i < 100 && (await cache.pendingChanges()).length > 0; i++) {
	await auto.whenIdle()
	await new Promise((r) => setTimeout(r, 5))
}
console.log('after debounced push pending:', (await cache.pendingChanges()).length)

// Conflict barrier: auto-sync never resolves implicitly.
await cache.from<Parent>('parents').update({ id: 1 }, { name: 'local-c' })
await db('parents').where('id', 1).update({ name: 'remote-c' })
auto.trigger()
for (let i = 0; i < 80 && !(await cache.getStatus()).conflictPending; i++) await auto.whenIdle()
console.log('conflict barrier:', (await cache.getStatus()).conflictPending)
await cache.resolve([{ table: 'parents', key: 1, choice: 'local' }])

await cache.resetPartition()
console.log(
	'after reset pending/rows:',
	(await cache.getStatus()).pendingCount,
	(await cache.from<Parent>('parents').toArray()).length
)
auto.stop()
unsub()
await db.destroy()
console.log('cache-auto-sync example ok')
