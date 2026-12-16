// biome-ignore-all lint/suspicious/noConsole: executable example
// Durable client batches: crash-after-commit recovery end-to-end (SQLite).
// The first push commits remotely but its ack is "lost"; a fresh store
// instance over the same IndexedDB journal replays the exact submission
// against the replay-capable Knex endpoint — no duplicate effect, later
// local edits survive.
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
await db('parents').insert([{ name: 'P1' }])
await setupCacheTracking(db, descriptor)
const server = new KnexCacheServer(db, descriptor)
console.log('replay advertised:', (await server.describe('fam')).replay?.supported)

const cfg = cachedDbConfig(`durable-example-${Date.now()}`)
const cache = new BrowserCachedStore(cfg, descriptor, { pov: 'alice', transport: server })
console.log('pull:', (await cache.pull()).status)
await cache.from<Parent>('parents').insert([{ id: 0, name: 'offline-1' }])

let lostOnce = false
const dropping = {
	describe: server.describe.bind(server),
	pull: (r: never) => server.pull(r),
	push: async (r: never) => {
		const res = await server.push(r)
		if (!lostOnce) {
			lostOnce = true
			throw new Error('ack lost (simulated crash)')
		}
		return res
	},
}
const flaky = new BrowserCachedStore(cfg, descriptor, {
	pov: 'alice',
	transport: dropping as never,
})
console.log('first push:', (await flaky.push()).status) // reconciliation-required (uncertain)
console.log('journal:', (await flaky.durableSubmission())?.state)
await flaky.from<Parent>('parents').insert([{ id: 0, name: 'later-edit' }])

// "Reload": fresh instance, same journal. Recovery replays the frozen bytes.
const recovered = new BrowserCachedStore(cfg, descriptor, { pov: 'alice', transport: server })
console.log('recover:', (await recovered.recoverDurable()).status)
console.log(
	'pending after recovery:',
	(await recovered.pendingChanges()).map((p) => p.row?.name)
)
console.log('second push:', (await recovered.push()).status)
const count = Number(
	(
		(await db('parents').where('name', 'offline-1').count()) as never as { 'count(*)': number }[]
	)[0]?.['count(*)']
)
console.log('server rows named offline-1:', count)
await db.destroy()
if (count !== 1) throw new Error(`expected exactly 1 offline-1 row, found ${count}`)
console.log('durable-batches example ok')
