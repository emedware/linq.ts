import './setup'
import { createFetchCacheTransport } from '@linq.ts/core/cache-http'
import { createCacheHttpHandlers } from '@linq.ts/core/cache-http-server'
import type { CacheSyncStoreDescriptor } from '@linq.ts/core/cache-sync'
import { expect } from 'chai'
import knex, { type Knex } from 'knex'
import { KnexCacheServer, setupCacheTracking } from '../../knex/src/cache-server-entry'
import { BrowserCachedStore, cachedDbConfig } from '../src/cache-entry'
import { freshDb } from './helpers'

interface Parent {
	id: number
	name: string
}
const descriptor: CacheSyncStoreDescriptor = {
	storeId: 'fam',
	schemaGeneration: 'v1',
	tables: [{ table: 'parents', keyColumns: ['id'], generatedKeyColumn: 'id' }],
}
async function makePair(pov = 'alice') {
	const db = knex({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
	})
	await db.schema.createTable('parents', (t: Knex.TableBuilder) => {
		t.increments('id')
		t.string('name')
	})
	await db('parents').insert([{ name: 'P1' }, { name: 'P2' }])
	await setupCacheTracking(db, descriptor)
	const server = new KnexCacheServer(db, descriptor)
	const cache = new BrowserCachedStore(cachedDbConfig(freshDb()), descriptor, {
		pov,
		transport: server,
	})
	return { db, server, cache }
}
describe('browser cached store end-to-end', () => {
	it('pull bootstrap, offline insert temp id, push remaps', async () => {
		const { db, cache } = await makePair()
		expect((await cache.pull()).status).to.equal('applied')
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.deep.equal([
			'P1',
			'P2',
		])
		const ins = await cache.from<Parent>('parents').insertGet([{ id: 0, name: 'offline' }])
		expect(ins[0]?.id).to.be.lessThan(0)
		expect((await cache.pendingChanges()).length).to.equal(1)
		const pushed = await cache.push()
		expect(pushed.status).to.equal('accepted')
		expect(pushed.mappings.length).to.equal(1)
		expect(
			Number(((await db('parents').where('name', 'offline').count()) as any)[0]['count(*)'])
		).to.equal(1)
		expect(
			(await cache.from<Parent>('parents').toArray()).find((r) => r.name === 'offline')?.id
		).to.be.greaterThan(0)
		expect((await cache.pendingChanges()).length).to.equal(0)
		await db.destroy()
	})
	it('conflicted pull RAM-only, blocks push, reload rediscovers, keep-local push', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').update({ id: 1 }, { name: 'local-1' })
		await db('parents').where('id', 1).update({ name: 'remote-1' })
		const outcome = await cache.pull()
		expect(outcome.status).to.equal('conflicted')
		expect(outcome.conflicts[0]?.remoteRow?.name).to.equal('remote-1')
		const cache2 = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'alice',
			transport: cache.__options.transport,
		})
		expect(
			(
				await cache2
					.from<Parent>('parents')
					.where((r) => r.id === 1)
					.first()
			).name
		).to.equal('local-1')
		expect(cache2.hasCandidate).to.equal(false)
		expect((await cache2.pull()).status).to.equal('conflicted')
		expect((await cache2.push()).status).to.equal('refused')
		expect((await cache2.resolve([{ table: 'parents', key: 1, choice: 'local' }])).status).to.equal(
			'applied'
		)
		expect((await cache2.pendingChanges()).length).to.equal(1)
		expect((await cache2.push()).status).to.equal('accepted')
		expect((await db('parents').where('id', 1).first())?.name).to.equal('local-1')
		await db.destroy()
	})
	it('accept-remote, insert+delete cancel, POV isolation', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		const tmp = await cache.from<Parent>('parents').insertGet([{ id: 0, name: 'temp' }])
		await cache.from<Parent>('parents').delete({ id: tmp[0]?.id as number })
		expect((await cache.pendingChanges()).length).to.equal(0)
		await cache.from<Parent>('parents').update({ id: 2 }, { name: 'loc2' })
		await db('parents').where('id', 2).update({ name: 'rem2' })
		expect((await cache.pull()).status).to.equal('conflicted')
		await cache.resolve([{ table: 'parents', key: 2, choice: 'remote' }])
		expect(
			(
				await cache
					.from<Parent>('parents')
					.where((r) => r.id === 2)
					.first()
			).name
		).to.equal('rem2')
		expect((await cache.pendingChanges()).length).to.equal(0)
		cache.setPOV('bob')
		expect(await cache.from<Parent>('parents').toArray()).to.deep.equal([])
		await db.destroy()
	})
	it('two tabs unique temp ids and both edits push', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		const tab2 = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'alice',
			transport: cache.__options.transport,
		})
		const a = await cache.from<Parent>('parents').insertGet([{ id: 0, name: 'tabA' }])
		const b = await tab2.from<Parent>('parents').insertGet([{ id: 0, name: 'tabB' }])
		expect(a[0]?.id).to.not.equal(b[0]?.id)
		expect((await tab2.push()).status).to.equal('accepted')
		expect(
			Number(
				((await db('parents').whereIn('name', ['tabA', 'tabB']).count()) as any)[0]['count(*)']
			)
		).to.equal(2)
		await db.destroy()
	})
	it('expired cursor re-download preserves pending insert', async () => {
		const { db, cache, server } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'keepme' }])
		await db('parents').insert([{ name: 'noise-1' }, { name: 'noise-2' }])
		await server.maintain({ retentionEpoch: 0, oldestCursorBoundary: 0, retainOps: 1 })
		const outcome = await cache.pull()
		expect(['applied', 'conflicted']).to.include(outcome.status)
		expect(
			(await cache.pendingChanges()).some((p) => (p.row as unknown as Parent)?.name === 'keepme')
		).to.equal(true)
		expect((await cache.push()).status).to.equal('accepted')
		expect(
			Number(((await db('parents').where('name', 'keepme').count()) as any)[0]['count(*)'])
		).to.equal(1)
		await db.destroy()
	})
})

describe('browser cached store review regressions', () => {
	it('incremental resolve() accumulates earlier decisions (local + replacement survive)', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').update({ id: 1 }, { name: 'local-1' })
		await cache.from<Parent>('parents').update({ id: 2 }, { name: 'local-2' })
		await db('parents')
			.whereIn('id', [1, 2])
			.update({ name: db.raw("name || '-remote'") })
		const conflicted = await cache.pull()
		expect(conflicted.status).to.equal('conflicted')
		expect(conflicted.conflicts.length).to.equal(2)
		// Resolve only #1 this round (keep-local); #2 stays conflicted, cursor unmoved.
		const partial = await cache.resolve([{ table: 'parents', key: 1, choice: 'local' }])
		expect(partial.status).to.equal('conflicted')
		expect(partial.conflicts.length).to.equal(1)
		expect((await cache.pendingChanges()).some((p) => p.key === 1)).to.equal(true)
		// Resolve #2 with a replacement value. The earlier keep-local for #1 must survive.
		const done = await cache.resolve([
			{ table: 'parents', key: 2, choice: 'replacement', row: { id: 2, name: 'replaced-2' } },
		])
		expect(done.status).to.equal('applied')
		const pend = await cache.pendingChanges()
		expect(pend.find((p) => p.key === 1)?.row?.name).to.equal('local-1')
		expect(pend.find((p) => p.key === 2)?.row?.name).to.equal('replaced-2')
		// Rows visible locally already reflect both decisions.
		const rows = await cache.from<Parent>('parents').toArray()
		expect(rows.find((r) => r.id === 1)?.name).to.equal('local-1')
		expect(rows.find((r) => r.id === 2)?.name).to.equal('replaced-2')
		const pushed = await cache.push()
		expect(pushed.status).to.equal('accepted')
		expect((await db('parents').where('id', 1).first())?.name).to.equal('local-1')
		expect((await db('parents').where('id', 2).first())?.name).to.equal('replaced-2')
		await db.destroy()
	})
	it('push acknowledgement does not overwrite a newer local edit made mid-request', async () => {
		const { db, cache, server } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').update({ id: 1 }, { name: 'v1' })
		// Transport wrapper: while the server push is in flight, a "second tab"
		// edits the same row. The ack must keep the newer edit visible + pending.
		const basePush = server.push.bind(server)
		let edited = false
		cache.__options.transport = {
			describe: (s: string) => server.describe(s),
			pull: (r: never) => server.pull(r),
			push: async (r: never) => {
				if (!edited) {
					edited = true
					await cache.from<Parent>('parents').update({ id: 1 }, { name: 'v2-newer' })
				}
				return basePush(r)
			},
		}
		const pushed = await cache.push()
		expect(pushed.status).to.equal('accepted')
		const row = await cache
			.from<Parent>('parents')
			.where((r) => r.id === 1)
			.first()
		expect(row.name).to.equal('v2-newer')
		const pend = await cache.pendingChanges()
		expect(pend.find((p) => p.key === 1)?.row?.name).to.equal('v2-newer')
		await db.destroy()
	})

	it('resolve preserves pending edits on keys touched remotely by the candidate', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').update({ id: 1 }, { name: 'local-1' })
		await db('parents').where('id', 1).update({ name: 'remote-1' })
		await db('parents').where('id', 2).update({ name: 'remote-2' })
		expect((await cache.pull()).status).to.equal('conflicted')
		// Local edit on a key the candidate also touched remotely, made while the
		// conflict is pending: resolve() must keep it pending and visible.
		await cache.from<Parent>('parents').update({ id: 2 }, { name: 'local-2-later' })
		expect((await cache.resolve([{ table: 'parents', key: 1, choice: 'remote' }])).status).to.equal(
			'applied'
		)
		const rows = await cache.from<Parent>('parents').toArray()
		expect(rows.find((r) => r.id === 1)?.name).to.equal('remote-1')
		expect(rows.find((r) => r.id === 2)?.name).to.equal('local-2-later')
		const pend = await cache.pendingChanges()
		expect(pend.find((p) => p.key === 2)?.row?.name).to.equal('local-2-later')
		expect(pend.some((p) => p.key === 1)).to.equal(false)
		await db.destroy()
	})

	it('partial resolve remote decision drops that key pending after final resolve', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').update({ id: 1 }, { name: 'local-1' })
		await cache.from<Parent>('parents').update({ id: 2 }, { name: 'local-2' })
		await db('parents')
			.whereIn('id', [1, 2])
			.update({ name: db.raw("name || '-remote'") })
		expect((await cache.pull()).status).to.equal('conflicted')
		const partial = await cache.resolve([{ table: 'parents', key: 1, choice: 'remote' }])
		expect(partial.status).to.equal('conflicted')
		expect((await cache.resolve([{ table: 'parents', key: 2, choice: 'local' }])).status).to.equal(
			'applied'
		)
		const pend = await cache.pendingChanges()
		expect(pend.some((p) => p.key === 1)).to.equal(false)
		expect(pend.some((p) => p.key === 2)).to.equal(true)
		const row1 = await cache
			.from<Parent>('parents')
			.where((r) => r.id === 1)
			.first()
		expect(row1.name).to.equal('P1-remote')
		await db.destroy()
	})

	describe('browser client via core/cache-http without a Knex import in the client graph (2.2)', () => {
		it('generic fetch transport works with the cached store over real HTTP handlers', async () => {
			const db = knex({
				client: 'sqlite3',
				connection: { filename: ':memory:' },
				useNullAsDefault: true,
			})
			await db.schema.createTable('parents', (t: Knex.TableBuilder) => {
				t.increments('id')
				t.string('name')
			})
			await db('parents').insert([{ name: 'P1' }])
			await setupCacheTracking(db, descriptor)
			const serverHandlers = createCacheHttpHandlers(new KnexCacheServer(db, descriptor))
			// Client side below imports only core/cache-http + the local store;
			// the loopback fetch stands in for the browser network.
			const transport = createFetchCacheTransport('https://sync.example/api', {
				fetch: (async (url: string | URL | Request, init?: RequestInit) =>
					serverHandlers.fetch(
						new Request(url, { method: init?.method, headers: init?.headers, body: init?.body })
					)) as typeof fetch,
			})
			const cache = new BrowserCachedStore(cachedDbConfig(freshDb()), descriptor, {
				pov: 'alice',
				transport,
			})
			expect((await cache.pull()).status).to.equal('applied')
			expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.deep.equal([
				'P1',
			])
			await cache.from<Parent>('parents').insert([{ id: 0, name: 'remote-offline' }])
			expect((await cache.push()).status).to.equal('accepted')
			expect(
				Number(
					((await db('parents').where('name', 'remote-offline').count()) as any)[0]['count(*)']
				)
			).to.equal(1)
			await db.destroy()
		})
		it('idb/cache source imports no remote provider implementation', async () => {
			const { readFileSync } = await import('node:fs')
			const { dirname, join } = await import('node:path')
			const { fileURLToPath } = await import('node:url')
			const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')
			for (const file of ['cache-entry.ts', 'cache-store.ts', 'shared.ts']) {
				let code = ''
				try {
					code = readFileSync(join(src, file), 'utf8')
				} catch {
					continue
				}
				expect(code, `${file} must not import knex`).to.not.match(/from\s+['"][^'"]*knex/)
				expect(code, `${file} must not import mongodb`).to.not.match(/from\s+['"][^'"]*mongodb/)
				expect(code, `${file} must not import cache-server`).to.not.match(/cache-server/)
				expect(code, `${file} must not import google-sheets`).to.not.match(/google-sheets/)
			}
		})
	})
})
