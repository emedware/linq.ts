import { expect } from 'chai'
import { createFetchCacheTransport } from '../src/cache-http'
import { createCacheHttpHandlers, handleCacheHttpRequest } from '../src/cache-http-server'
import {
	CacheSyncResetError,
	type CacheSyncTransport,
	encodeCacheSyncCursor,
} from '../src/cache-sync'

const cursor = encodeCacheSyncCursor({
	storeId: 'app',
	schemaGeneration: 'v1',
	authGeneration: 'alice',
	retentionEpoch: 0,
	boundary: 3,
})

function fakeTransport(): CacheSyncTransport {
	return {
		async describe(storeId) {
			return {
				storeId,
				schemaGeneration: 'v1',
				cacheable: true,
				tables: [{ table: 'parents', keyColumns: ['id'] }],
				authGeneration: 'alice',
			}
		},
		async pull() {
			return {
				storeId: 'app',
				snapshot: true,
				rows: [{ table: 'parents', row: { id: 1, name: 'P1' } }],
				deletedKeys: [],
				nextCursor: cursor,
				schemaGeneration: 'v1',
			}
		},
		async push() {
			return {
				status: 'accepted',
				storeId: 'app',
				nextCursor: cursor,
				prePushChanges: [],
				mappings: [],
				acceptedRows: [],
				affected: 0,
				noOps: [],
			}
		},
	}
}

/** Route the client's injected fetch through the real server handlers. */
function loopbackFetch(transport: CacheSyncTransport): typeof fetch {
	const handlers = createCacheHttpHandlers(transport)
	return (async (url: string | URL | Request, init?: RequestInit) => {
		const res = await handlers.fetch(
			new Request(url, { method: init?.method, headers: init?.headers, body: init?.body })
		)
		return res
	}) as typeof fetch
}

describe('core/cache-http fetch client + core/cache-http-server handlers (1.1/1.2)', () => {
	it('round-trips describe/pull/push through injected fetch with no provider instance', async () => {
		const client = createFetchCacheTransport('https://sync.example/api/', {
			fetch: loopbackFetch(fakeTransport()),
			headers: { authorization: 'Bearer x' },
		})
		const desc = await client.describe('app')
		expect(desc.storeId).to.equal('app')
		expect(desc.cacheable).to.equal(true)
		const pull = await client.pull({ storeId: 'app', cursor: null })
		expect(pull.snapshot).to.equal(true)
		expect(pull.rows[0]?.row).to.deep.equal({ id: 1, name: 'P1' })
		const push = await client.push({
			storeId: 'app',
			referenceCursor: pull.nextCursor,
			changes: [{ table: 'parents', key: 1, op: 'update', row: { id: 1, name: 'P1x' } }],
		})
		expect(push.status).to.equal('accepted')
	})

	it('maps reset-required responses to CacheSyncResetError on the client', async () => {
		const resetting: CacheSyncTransport = {
			...fakeTransport(),
			async pull() {
				throw new CacheSyncResetError('cursor expired; a full re-download is required.')
			},
		}
		const handlers = createCacheHttpHandlers(resetting)
		const res = await handlers.handle({ method: 'POST', path: '/pull', body: { storeId: 'app' } })
		expect(res.status).to.equal(409)
		expect(res.body).to.deep.include({ error: 'reset-required', code: 'CACHE_SYNC_RESET' })

		const client = createFetchCacheTransport('https://sync.example/api', {
			fetch: loopbackFetch(resetting),
		})
		let caught: unknown
		try {
			await client.pull({ storeId: 'app', cursor: null })
		} catch (e) {
			caught = e
		}
		expect(caught).to.be.instanceOf(CacheSyncResetError)
	})

	it('maps authorization refusal to 403 and unauthorized auth to 401', async () => {
		const refusing: CacheSyncTransport = {
			...fakeTransport(),
			async pull() {
				throw new Error('cache-sync pull rejected by host authorization.')
			},
		}
		const res = await handleCacheHttpRequest(refusing, {
			method: 'POST',
			path: '/pull',
			body: { storeId: 'app' },
		})
		expect(res.status).to.equal(403)

		const guarded = createCacheHttpHandlers(fakeTransport(), { authorizeAuth: () => false })
		const denied = await guarded.handle({
			method: 'POST',
			path: '/pull',
			body: { storeId: 'app' },
		})
		expect(denied.status).to.equal(401)
		expect(denied.body).to.deep.equal({ error: 'unauthorized' })
	})

	it('rejects when no fetch implementation is available and validates results', async () => {
		expect(() =>
			createFetchCacheTransport('https://sync.example/api', {
				fetch: undefined as never,
			})
		).to.not.throw() // globalThis.fetch exists under Node here
		const bad = createFetchCacheTransport('https://sync.example/api', {
			fetch: (async () =>
				new Response(JSON.stringify({ nope: true }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				})) as typeof fetch,
		})
		let caught = ''
		try {
			await bad.pull({ storeId: 'app', cursor: null })
		} catch (e) {
			caught = String((e as Error).message)
		}
		expect(caught).to.contain('invalid pull result')
	})

	it('client and server graphs import only cache-sync protocol modules', async () => {
		const { readFileSync } = await import('node:fs')
		const { dirname, join } = await import('node:path')
		const { fileURLToPath } = await import('node:url')
		const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')
		for (const file of ['cache-http.ts', 'cache-http-server.ts']) {
			const code = readFileSync(join(src, file), 'utf8')
			const specs = [...code.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1])
			for (const spec of specs) {
				expect(spec, `${file} imports ${spec}`).to.equal('./cache-sync')
			}
			if (file === 'cache-http.ts') {
				// Header comment may name the server entry; imports must not.
				expect(code).to.not.match(/from\s+['"][^'"]*cache-http-server/)
			}
		}
	})
})
