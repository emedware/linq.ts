// Runnable sync-client-only example (add-provider-entrypoint-separation 3.3):
// injected fetch + `@linq.ts/core/cache-http`, with NO remote LINQ provider
// instance, Knex server, or credentials. The loopback fetch stands in for
// the network and answers from an in-memory CacheSyncTransport.
import assert from 'node:assert/strict'
import { createFetchCacheTransport } from '@linq.ts/core/cache-http'
import { encodeCacheSyncCursor } from '@linq.ts/core/cache-sync'

const cursor = encodeCacheSyncCursor({
	storeId: 'app',
	schemaGeneration: 'v1',
	authGeneration: 'alice',
	retentionEpoch: 0,
	boundary: 3,
})
const seen = []
const loopbackFetch = async (url, init) => {
	seen.push(init?.method ?? 'GET')
	const isDescribe = String(url).includes('/describe')
	const body = isDescribe
		? { storeId: 'app', schemaGeneration: 'v1', cacheable: true, tables: [{ table: 'parents', keyColumns: ['id'] }], authGeneration: 'alice' }
		: String(url).includes('/pull')
			? { storeId: 'app', snapshot: true, rows: [{ table: 'parents', row: { id: 1, name: 'P1' } }], deletedKeys: [], nextCursor: cursor, schemaGeneration: 'v1' }
			: { status: 'accepted', storeId: 'app', nextCursor: cursor, prePushChanges: [], mappings: [], acceptedRows: [], affected: 1, noOps: [] }
	return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

const transport = createFetchCacheTransport('https://sync.example/api/', { fetch: loopbackFetch })
const desc = await transport.describe('app')
assert.equal(desc.cacheable, true)
const pull = await transport.pull({ storeId: 'app', cursor: null })
assert.deepEqual(pull.rows[0].row, { id: 1, name: 'P1' })
const push = await transport.push({
	storeId: 'app',
	referenceCursor: pull.nextCursor,
	changes: [{ table: 'parents', key: 1, op: 'update', row: { id: 1, name: 'P1x' } }],
})
assert.equal(push.status, 'accepted')
assert.deepEqual(seen, ['GET', 'POST', 'POST'])
console.log('sync-client-only ok')
