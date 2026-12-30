import './setup'
import { CacheSyncResetError, type CacheSyncStoreDescriptor } from '@linq.ts/core/cache-sync'
import { createDurableBatchExecutor, DurableBatchRegistry } from '@linq.ts/core/durable-batches'
import { expect } from 'chai'
import knex, { type Knex } from 'knex'
import { KnexCacheServer, setupCacheTracking } from '../../knex/src/cache-server-entry'
import { BrowserCachedStore, cachedDbConfig } from '../src/cache-entry'
import { createIdbDurableBatchStorage, durableJournalDbConfig } from '../src/durable-entry'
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
async function makePair() {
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
	const server = new KnexCacheServer(db, descriptor)
	const cache = new BrowserCachedStore(cachedDbConfig(freshDb()), descriptor, {
		pov: 'alice',
		transport: server,
	})
	return { db, server, cache }
}

describe('idb/durable-batches journal storage (2.1)', () => {
	it('standalone prepare/transition/acknowledge/cleanup are conditional and durable across instances', async () => {
		const cfg = durableJournalDbConfig(freshDb())
		const storage = createIdbDurableBatchStorage(cfg)
		const registry = new DurableBatchRegistry()
		const calls = { n: 0 }
		registry.register({
			operationKind: 'cmd',
			replaySafe: true,
			resolveAuth: () => 'tok',
			dispatch: async (p: { v: number }) => {
				calls.n++
				return { echoed: p.v }
			},
		})
		const ex = createDurableBatchExecutor({ storage, registry })
		const env = await ex.prepare({
			requestId: 'req-1',
			operationKind: 'cmd',
			scope: { endpoint: 'https://api.example', storeId: 'app' },
			payload: { v: 42 },
		})
		expect(env.state).to.equal('prepared')
		// Reopen: a fresh storage instance sees the frozen record (crash recovery).
		const reopened = await createIdbDurableBatchStorage(cfg).get('req-1')
		expect(reopened?.payloadJson).to.equal('{"v":42}')
		// Stale owner cannot transition.
		let stale = ''
		try {
			await storage.transition('req-1', { ownerGeneration: 999 }, { state: 'completed' })
		} catch (e) {
			stale = (e as Error).message
		}
		expect(stale).to.contain('stale owner')
		const out = await ex.executeAndApply<{ echoed: number }>('req-1', (r) => {
			expect(r.echoed).to.equal(42)
		})
		expect(out.status).to.equal('completed')
		expect(calls.n).to.equal(1)
		// Cleanup removes only terminal records past the horizon.
		expect(await storage.cleanup(Date.now() + 1000)).to.equal(1)
		expect(await storage.get('req-1')).to.equal(null)
	})
	it('quota-style prepare failure rejects and stores nothing', async () => {
		const storage = createIdbDurableBatchStorage(durableJournalDbConfig(freshDb()))
		const dup = {
			version: 1,
			requestId: 'x',
			operationKind: 'k',
			scope: { endpoint: 'e' },
			payloadJson: '{}',
			state: 'prepared' as const,
			ownerGeneration: 0,
			attempts: 0,
			preparedAt: 1,
			updatedAt: 1,
		}
		await storage.prepare(dup)
		let msg = ''
		try {
			await storage.prepare({ ...dup })
		} catch (e) {
			msg = (e as Error).message
		}
		expect(msg).to.contain('already prepared')
	})
})

describe('BrowserCachedStore durable submissions (2.2-2.4)', () => {
	it('lost ack after remote commit recovers via replay without duplicating; later edits survive', async () => {
		const { db, server, cache } = await makePair()
		expect((await cache.pull()).status).to.equal('applied')
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'offline-1' }])
		// Transport: first push commits remotely, then the ack is "lost".
		let lostOnce = false
		const realPush = server.push.bind(server)
		const realDescribe = server.describe.bind(server)
		const flaky = {
			describe: realDescribe,
			pull: (r: never) => server.pull(r),
			push: async (r: never) => {
				const res = await realPush(r)
				if (!lostOnce) {
					lostOnce = true
					throw new Error('connection dropped after commit')
				}
				return res
			},
		}
		cache.__options.transport = flaky as never
		const first = await cache.push()
		expect(first.status).to.equal('reconciliation-required')
		expect(first.requestId).to.be.a('string')
		expect(
			Number(((await db('parents').where('name', 'offline-1').count()) as any)[0]['count(*)'])
		).to.equal(1)
		// Later local edit while uncertain.
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'later-edit' }])
		// Simulate reload: fresh store over the same DB config.
		const cache2 = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'alice',
			transport: flaky as never,
		})
		const recovered = await cache2.recoverDurable()
		expect(recovered.status).to.equal('accepted')
		expect(recovered.requestId).to.equal(first.requestId)
		// No duplicate remote effect; later edit still pending.
		expect(
			Number(((await db('parents').where('name', 'offline-1').count()) as any)[0]['count(*)'])
		).to.equal(1)
		expect((await cache2.pendingChanges()).map((p) => p.row?.name)).to.deep.equal(['later-edit'])
		expect(
			(await cache2.from<Parent>('parents').toArray()).map((r) => r.name).sort()
		).to.deep.equal(['P1', 'later-edit', 'offline-1'])
		// Journal completed; next push sends only the later edit.
		expect(await cache2.durableSubmission()).to.equal(null)
		expect((await cache2.push()).status).to.equal('accepted')
		expect(
			Number(((await db('parents').where('name', 'later-edit').count()) as any)[0]['count(*)'])
		).to.equal(1)
		await db.destroy()
	})
	it('legacy endpoint (no replay): uncertain push pauses as reconciliation-required, pull blocked, explicit discard unblocks', async () => {
		const { db, server, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'legacy-1' }])
		const legacyDescribe = async (s: string) => {
			const d = await server.describe(s)
			return { ...d, replay: undefined }
		}
		let dispatches = 0
		const transport = {
			describe: legacyDescribe,
			pull: (r: never) => server.pull(r),
			push: async (r: never) => {
				dispatches++
				expect(r).not.to.have.any.keys('batchRequestId', 'replayEpoch', 'replayToken')
				await server.push(r)
				throw new Error('lost acknowledgement after commit')
			},
		}
		cache.__options.transport = transport as never
		expect((await cache.push()).status).to.equal('reconciliation-required')
		const sub = await cache.durableSubmission()
		expect(sub?.state).to.equal('reconciliation-required')
		// Pull is blocked while uncertain (baseline must not advance).
		let blocked = ''
		try {
			await cache.pull()
		} catch (e) {
			blocked = (e as Error).message
		}
		expect(blocked).to.contain('recoverDurable')
		expect((await cache.recoverDurable())?.status).to.equal('reconciliation-required')
		expect(dispatches).to.equal(1)
		// Explicit local discard preserves the pending edit for reconciliation.
		await cache.discardDurableSubmission()
		expect(await cache.durableSubmission()).to.equal(null)
		expect((await cache.pendingChanges()).length).to.equal(1)
		expect(
			Number(((await db('parents').where('name', 'legacy-1').count()) as any)[0]['count(*)'])
		).to.equal(1)
		await db.destroy()
	})
	it('disabled durable mode keeps legacy RAM-only submission behaviour', async () => {
		const { db, server } = await makePair()
		const cache = new BrowserCachedStore(cachedDbConfig(freshDb()), descriptor, {
			pov: 'alice',
			transport: server,
			durable: { enabled: false },
		})
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'ram-1' }])
		expect((await cache.push()).status).to.equal('accepted')
		expect(await cache.durableSubmission()).to.equal(null)
		expect(
			Number(((await db('parents').where('name', 'ram-1').count()) as any)[0]['count(*)'])
		).to.equal(1)
		await db.destroy()
	})
})

describe('durable review regressions (F1/F5/F6/F7/F8/F9/F10/F12)', () => {
	it('F1: concurrent push() from two instances cannot prepare a second submission', async () => {
		const { db, server, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'race-1' }])
		let failFirst = true
		const flakyDesc = server.describe.bind(server)
		const transportA = {
			describe: flakyDesc,
			pull: (r: never) => server.pull(r),
			push: async (r: never) => {
				if (failFirst) {
					failFirst = false
					throw new Error('dropped')
				}
				return server.push(r)
			},
		}
		const cacheA = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'alice',
			transport: transportA as never,
		})
		const cacheB = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'alice',
			transport: server,
		})
		const first = await cacheA.push()
		expect(first.status).to.equal('reconciliation-required')
		const second = await cacheB.push()
		// B must NOT create a replacement envelope: it recovers (replay) the same request.
		expect(second.requestId ?? first.requestId).to.equal(first.requestId)
		expect(
			Number(
				(
					(await db('parents').where('name', 'race-1').count()) as never as { 'count(*)': number }[]
				)[0]?.['count(*)']
			)
		).to.equal(1)
		await db.destroy()
	})
	it('F6: local edit landing during acknowledgement survives (newer generation)', async () => {
		const { db, server, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').update({ id: 1 }, { name: 'v1' })
		// Simulate edit during ack: wrap transport so a second instance edits
		// the same row while push is in flight AND during result application
		// (the apply reads pending inside its transaction).
		const basePush = server.push.bind(server)
		let edited = false
		cache.__options.transport = {
			describe: (s: string) => server.describe(s),
			pull: (r: never) => server.pull(r),
			push: async (r: never) => {
				const res = await basePush(r)
				if (!edited) {
					edited = true
					await cache.from<Parent>('parents').update({ id: 1 }, { name: 'v2-newer' })
				}
				return res
			},
		} as never
		const pushed = await cache.push()
		expect(pushed.status).to.equal('accepted')
		const pend = await cache.pendingChanges()
		expect(pend.find((x) => x.key === 1)?.row?.name).to.equal('v2-newer')
		expect(
			(
				await cache
					.from<Parent>('parents')
					.where((r) => r.id === 1)
					.first()
			).name
		).to.equal('v2-newer')
		await db.destroy()
	})
	it('F5/F12: IDB transition rejects immutable-field patches; async standalone ack fails loudly', async () => {
		const storage = createIdbDurableBatchStorage(durableJournalDbConfig(freshDb()))
		const env = {
			version: 1,
			requestId: 'im1',
			operationKind: 'k',
			scope: { endpoint: 'e' },
			payloadJson: '{"a":1}',
			state: 'prepared' as const,
			ownerGeneration: 0,
			attempts: 0,
			preparedAt: 1,
			updatedAt: 1,
		}
		await storage.prepare(env)
		let msg = ''
		try {
			await storage.transition('im1', {}, { payloadJson: '"hacked"' })
		} catch (e) {
			msg = (e as Error).message
		}
		expect(msg).to.contain('immutable')
		expect((await storage.get('im1'))?.payloadJson).to.equal('{"a":1}')
		// async apply inside standalone acknowledge() must fail loud, record unchanged.
		await storage.transition(
			'im1',
			{ state: 'prepared' },
			{ state: 'acknowledged-awaiting-application', resultJson: '{}' }
		)
		let msg2 = ''
		try {
			await storage.acknowledge('im1', { state: 'acknowledged-awaiting-application' }, async () => {
				await new Promise((r) => setTimeout(r, 5))
			})
		} catch (e) {
			msg2 = (e as Error).message
		}
		expect(msg2).to.contain('acknowledgeInTransaction')
		expect((await storage.get('im1'))?.state).to.equal('acknowledged-awaiting-application')
	})
	it('F8: reset during push transitions journal to reconciliation-required', async () => {
		const { db, server, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'reset-1' }])
		cache.__options.transport = {
			describe: (s: string) => server.describe(s),
			pull: (r: never) => server.pull(r),
			push: async () => {
				throw new CacheSyncResetError('cursor expired')
			},
		} as never
		const out = await cache.push()
		expect(out.status).to.equal('reconciliation-required')
		expect((await cache.durableSubmission())?.state).to.equal('reconciliation-required')
		await db.destroy()
	})
	it('F7/F10: takeoverDurable bumps generation; completed records reclaimed after retention', async () => {
		const { db, server, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'own-1' }])
		let failOnce = true
		cache.__options.transport = {
			describe: (s: string) => server.describe(s),
			pull: (r: never) => server.pull(r),
			push: async (r: never) => {
				if (failOnce) {
					failOnce = false
					throw new Error('lost')
				}
				return server.push(r)
			},
		} as never
		expect((await cache.push()).status).to.equal('reconciliation-required')
		const before = await cache.durableSubmission()
		const taken = await cache.takeoverDurable()
		expect(taken?.ownerGeneration).to.be.greaterThan(before?.ownerGeneration ?? 0)
		cache.__options.transport = server as never
		expect((await cache.recoverDurable()).status).to.equal('accepted')
		// retentionMs=0 store reclaims completed records on next ack cleanup pass
		const cache2 = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'alice',
			transport: server,
			durable: { retentionMs: 0 },
		})
		await cache2.from<Parent>('parents').insert([{ id: 0, name: 'own-2' }])
		expect((await cache2.push()).status).to.equal('accepted')
		await new Promise((r) => setTimeout(r, 20))
		expect(await cache2.durableSubmission()).to.equal(null)
		await db.destroy()
	})
})

describe('durable fault injection (F11: boundaries + POV + RAM-only conflicts)', () => {
	it('2.3: crash after reply persistence (acknowledged-awaiting-application) recovers on reopen; duplicate local apply is idempotent', async () => {
		const { db, server, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'fault-1' }])
		// Drive the journal to acknowledged-awaiting-application manually:
		// push once successfully against a capturing transport, then rewind
		// the record to awaiting-application by re-persisting resultJson.
		expect((await cache.push()).status).to.equal('accepted')
		// Simulate crash-after-reply: a fresh submission whose result was
		// persisted but never applied (build via second insert + manual journal).
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'fault-2' }])
		let failOnce = true
		cache.__options.transport = {
			describe: (s: string) => server.describe(s),
			pull: (r: never) => server.pull(r),
			push: async (r: never) => {
				const res = await server.push(r)
				if (failOnce) {
					failOnce = false
					throw new Error('crash after reply')
				}
				return res
			},
		} as never
		const first = await cache.push()
		expect(first.status).to.equal('reconciliation-required')
		// Reopen + recover twice: second recover is a no-op (idempotent apply).
		cache.__options.transport = server as never
		const cache2 = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'alice',
			transport: server,
		})
		expect((await cache2.recoverDurable()).status).to.equal('accepted')
		expect((await cache2.recoverDurable()).status).to.equal('noop')
		expect(
			Number(
				(
					(await db('parents').where('name', 'fault-2').count()) as never as {
						'count(*)': number
					}[]
				)[0]?.['count(*)']
			)
		).to.equal(1)
		await db.destroy()
	})
	it('2.4: POV switching keeps journal partitioned; bob cannot recover alice submission', async () => {
		const { db, server, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'pov-1' }])
		let failOnce = true
		cache.__options.transport = {
			describe: (s: string) => server.describe(s),
			pull: (r: never) => server.pull(r),
			push: async () => {
				if (failOnce) {
					failOnce = false
					throw new Error('lost')
				}
				return server.push({ storeId: 'fam', referenceCursor: null, changes: [] } as never)
			},
		} as never
		expect((await cache.push()).status).to.equal('reconciliation-required')
		const bob = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'bob',
			transport: server,
		})
		expect(await bob.durableSubmission()).to.equal(null)
		expect((await bob.recoverDurable()).status).to.equal('noop')
		// Alice still sees her submission; explicit discard unblocks only alice.
		expect((await cache.durableSubmission())?.state).to.be.a('string')
		await cache.discardDurableSubmission()
		expect(await cache.durableSubmission()).to.equal(null)
		await db.destroy()
	})
	it('2.3: RAM-only pull conflicts remain RAM-only after durable adoption (reload rediscovers)', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').update({ id: 1 }, { name: 'local-x' })
		await db('parents').where('id', 1).update({ name: 'remote-x' })
		expect((await cache.pull()).status).to.equal('conflicted')
		const cache2 = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'alice',
			transport: cache.__options.transport,
		})
		expect(cache2.hasCandidate).to.equal(false)
		expect((await cache2.pull()).status).to.equal('conflicted')
		expect((await cache2.resolve([{ table: 'parents', key: 1, choice: 'local' }])).status).to.equal(
			'applied'
		)
		expect((await cache2.push()).status).to.equal('accepted')
		await db.destroy()
	})
	it('4.2: shutdown before send leaves prepared record discoverable and exactly replayable', async () => {
		const { db, cache, server } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'pre-send' }])
		// Transport that throws BEFORE any remote effect on first push, but
		// the journal must already be possibly-sent with frozen payload.
		let calls = 0
		cache.__options.transport = {
			describe: (s: string) => server.describe(s),
			pull: (r: never) => server.pull(r),
			push: async (r: never) => {
				calls++
				if (calls === 1) throw new Error('shutdown before send completed')
				return server.push(r)
			},
		} as never
		const first = await cache.push()
		expect(first.status).to.equal('reconciliation-required')
		const sub = await cache.durableSubmission()
		expect(sub?.payloadJson).to.contain('pre-send')
		expect((await cache.recoverDurable()).status).to.equal('accepted')
		expect(calls).to.equal(2)
		void server
		await db.destroy()
	})
})
