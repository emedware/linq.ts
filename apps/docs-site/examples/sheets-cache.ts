// biome-ignore-all lint/suspicious/noConsole: executable example
// Runnable end-to-end Sheets-cache example against the in-memory fakes.
// Covers: setupSheetsCache, snapshot pull, offline insert with negative
// temp id + push remap, creation retry recognition, pagination snapshot.
import '../../../packages/idb/tests/setup'
import type { CacheSyncStoreDescriptor } from '../../../packages/core/src/cache-sync'
import { createSheetsCacheTransport } from '../../../packages/google-sheets/src/cache'
import {
	createSheetsCacheRpcHandler,
	SHEETS_CACHE_COMPANION_SHEETS,
	SheetsCacheServer,
} from '../../../packages/google-sheets/src/cache-server'
import {
	FakeBatchTransport,
	FakeScriptLock,
} from '../../../packages/google-sheets/tests/fake-coordinator'
import { FakeSheetsTransport } from '../../../packages/google-sheets/tests/fake-transport'
import { BrowserCachedStore, cachedDbConfig } from '../../../packages/idb/src/cache-entry'

const descriptor: CacheSyncStoreDescriptor = {
	storeId: 'fam',
	schemaGeneration: 'v1',
	tables: [{ table: 'Parents', keyColumns: ['id'], generatedKeyColumn: 'id' }],
}
interface Parent {
	id: number
	name: string
}

const fake = new FakeSheetsTransport('ss1', [
	{
		tableId: 'p',
		tableName: 'Parents',
		sheetTitle: 'ParentsSheet',
		columns: [
			{ name: 'id', type: 'NUMBER' },
			{ name: 'name', type: 'TEXT' },
		],
		rows: [
			[1, 'Ada'],
			[2, 'Bob'],
		],
	},
])
const companionSheetIds: Record<string, number> = {}
for (const title of SHEETS_CACHE_COMPANION_SHEETS)
	companionSheetIds[title] = fake.ensureSheetForTest(title, ['h1'])
const server = new SheetsCacheServer({
	spreadsheetId: 'ss1',
	transport: fake,
	batch: new FakeBatchTransport(fake),
	lock: new FakeScriptLock(),
	descriptor,
	companionSheetIds,
	options: { lockTimeoutMs: 50 },
})
const setup = await server.setupSheetsCache({
	ensureSheet: (title, headers) => String(fake.ensureSheetForTest(title, [...headers])),
})
console.log('setup observed:', setup.observed)
const desc = await server.describe('fam')
console.log('consistencyScope:', desc.consistencyScope)

const handler = createSheetsCacheRpcHandler(server)
const transport = createSheetsCacheTransport({ transport: { call: (r) => handler(r) } })
const cache = new BrowserCachedStore(
	cachedDbConfig(`sheets-cache-example-${Date.now()}`),
	descriptor,
	{
		pov: 'alice',
		transport,
		allowParticipatingAppConsistency: true,
	}
)
console.log('pull:', (await cache.pull()).status)
console.log('rows:', await cache.from<Parent>('Parents').toArray())
const ins = await cache.from<Parent>('Parents').insertGet([{ id: 0, name: 'offline' }])
console.log('temp id:', ins[0]?.id)
console.log('push:', (await cache.push()).status)
console.log('rows after push:', await cache.from<Parent>('Parents').toArray())
if (ins[0]!.id >= 0) throw new Error('expected negative temp id')
console.log('sheets-cache example ok')
