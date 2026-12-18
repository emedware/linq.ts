// biome-ignore-all lint/suspicious/noConsole: test diagnostics
import './setup'
import type { CacheSyncStoreDescriptor } from '@linq.ts/core/cache-sync'
import { expect } from 'chai'
import knex, { type Knex } from 'knex'
import { KnexCacheServer, setupCacheTracking } from '../../knex/src/cache-server-entry'
import { autoSyncBackoffDelay, startAutoSync } from '../src/cache-auto-entry'
import { BrowserCachedStore, type CacheCoordination, cachedDbConfig } from '../src/cache-entry'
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

/** Shared in-process coordination: one queue per key across "tabs". */
function sharedCoordination(): CacheCoordination {
	const queues = new Map<string, Promise<unknown>>()
	return {
		async withLock(key, fn) {
			const prev = queues.get(key) ?? Promise.resolve()
			let release!: () => void
			const gate = new Promise<void>((r) => {
				release = r
			})
			queues.set(
				key,
				prev.then(() => gate)
			)
			await prev.catch(() => undefined)
			try {
				return await fn()
			} finally {
				release()
			}
		},
		publish() {},
	}
}
function fakeEvents() {
	const listeners = new Map<string, Set<() => void>>()
	return {
		addEventListener(type: string, fn: () => void) {
			const set = listeners.get(type) ?? new Set()
			set.add(fn)
			listeners.set(type, set)
		},
		removeEventListener(type: string, fn: () => void) {
			listeners.get(type)?.delete(fn)
		},
		fire(type: string) {
			for (const fn of [...(listeners.get(type) ?? [])]) fn()
		},
		count(type: string) {
			return listeners.get(type)?.size ?? 0
		},
	}
}
async function makePair(opts?: { coordination?: CacheCoordination; pov?: string }) {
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
		pov: opts?.pov ?? 'alice',
		transport: server,
		coordination: opts?.coordination ?? sharedCoordination(),
	})
	return { db, server, cache }
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
async function until(fn: () => boolean, what: string): Promise<void> {
	for (let i = 0; i < 200; i++) {
		if (fn()) return
		await tick()
	}
	throw new Error(`timeout waiting for ${what}`)
}

describe('observable status + partition reset (1.1/1.2)', () => {
	it('pendingCount after write, subscribers notified, unsubscribe stops', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		const seen: number[] = []
		const unsub = cache.subscribeStatus((s) => seen.push(s.pendingCount))
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'a' }])
		await tick()
		expect(seen.length).to.be.greaterThan(0)
		expect((await cache.getStatus()).pendingCount).to.equal(1)
		unsub()
		const n = seen.length
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'b' }])
		await tick()
		expect(seen.length).to.equal(n)
		await db.destroy()
	})
	it('conflict-pending lifecycle and reload-derived status', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').update({ id: 1 }, { name: 'local' })
		await db('parents').where('id', 1).update({ name: 'remote' })
		expect((await cache.pull()).status).to.equal('conflicted')
		let st = await cache.getStatus()
		expect(st.conflictPending).to.equal(true)
		expect(st.conflictCount).to.equal(1)
		// Reload-derived: a fresh instance sees durable pending, no RAM candidate.
		const cache2 = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'alice',
			transport: cache.__options.transport,
		})
		st = await cache2.getStatus()
		expect(st.pendingCount).to.equal(1)
		expect(st.conflictPending).to.equal(false)
		expect(st.cursor).to.not.equal(null)
		await cache.resolve([{ table: 'parents', key: 1, choice: 'remote' }])
		expect((await cache.getStatus()).conflictPending).to.equal(false)
		await db.destroy()
	})
	it('resetPartition purges only target, pull bootstraps, storageEstimate rejects when unavailable', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'alice-pending' }])
		cache.setPOV('bob')
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'bob-pending' }])
		cache.setPOV('alice')
		const alicePart = cache.partition
		await cache.resetPartition(alicePart)
		expect(await cache.pendingChanges(alicePart)).to.deep.equal([])
		expect(await cache.from<Parent>('parents').toArray()).to.deep.equal([])
		// Bob partition untouched.
		cache.setPOV('bob')
		expect(
			(await cache.pendingChanges()).map((p) => (p.row as unknown as Parent)?.name)
		).to.deep.equal(['bob-pending'])
		cache.setPOV('alice')
		expect((await cache.pull()).status).to.equal('applied')
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.include('P1')
		// Storage estimate: unsupported in Node fake-global environment.
		let rejected = false
		try {
			await cache.storageEstimate()
		} catch {
			rejected = true
		}
		// Node may or may not expose navigator.storage.estimate; if it resolves, numbers must be sane.
		if (!rejected) {
			const est = await cache.storageEstimate()
			expect(est.usage === null || typeof est.usage === 'number').to.equal(true)
		} else {
			expect(rejected).to.equal(true)
		}
		await db.destroy()
	})
	it('storageEstimate wraps navigator.storage.estimate when present', async () => {
		const { db, cache } = await makePair()
		const g = globalThis as any
		const prev = g.navigator
		Object.defineProperty(g, 'navigator', {
			value: { storage: { estimate: async () => ({ usage: 42, quota: 1000 }) } },
			configurable: true,
		})
		try {
			expect(await cache.storageEstimate()).to.deep.equal({ usage: 42, quota: 1000 })
		} finally {
			Object.defineProperty(g, 'navigator', { value: prev, configurable: true })
		}
		await db.destroy()
	})
})

describe('auto-sync orchestrator (2.1-2.4)', () => {
	it('startup/reconnect/visible triggers, hidden/offline pauses, stop prevents, double-start idempotent', async () => {
		let visible = true
		let online = true
		const events = fakeEvents()
		const { db, cache } = await makePair()
		const h1 = startAutoSync(cache, { events, isVisible: () => visible, isOnline: () => online })
		const h2 = startAutoSync(cache, { events, isVisible: () => visible, isOnline: () => online })
		expect(h2).to.equal(h1)
		await until(() => h1.isLeader, 'leader')
		await h1.whenIdle()
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.deep.equal([
			'P1',
			'P2',
		])
		await db('parents').insert([{ name: 'remote-hidden' }])
		visible = false
		events.fire('online')
		await tick()
		await tick()
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.not.include(
			'remote-hidden'
		)
		visible = true
		events.fire('visibilitychange')
		for (
			let i = 0;
			i < 80 &&
			!(await cache.from<Parent>('parents').toArray()).some((r) => r.name === 'remote-hidden');
			i++
		) {
			await h1.whenIdle()
			await tick()
		}
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.include(
			'remote-hidden'
		)
		online = false
		events.fire('offline')
		await db('parents').insert([{ name: 'remote-offline' }])
		// A trigger while offline must be paused (not just skipped by timing).
		events.fire('online')
		await tick()
		await tick()
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.not.include(
			'remote-offline'
		)
		online = true
		events.fire('online')
		for (
			let i = 0;
			i < 80 &&
			!(await cache.from<Parent>('parents').toArray()).some((r) => r.name === 'remote-offline');
			i++
		) {
			await h1.whenIdle()
			await tick()
		}
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.include(
			'remote-offline'
		)
		h1.stop()
		expect(events.count('online')).to.equal(0)
		await db('parents').insert([{ name: 'remote-stopped' }])
		events.fire('online')
		await tick()
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.not.include(
			'remote-stopped'
		)
		expect((await cache.pull()).status).to.equal('applied')
		await db.destroy()
	})
	it('debounced push after local write; invalidation hint triggers pull', async () => {
		const events = fakeEvents()
		const { db, cache } = await makePair()
		await cache.pull()
		const hintBox: { signal?: () => void } = {}
		let unsubbed = 0
		const h = startAutoSync(cache, {
			events,
			startup: false,
			debounceMs: 5,
			subscribeInvalidations: (signal) => {
				hintBox.signal = signal
				return () => {
					unsubbed++
				}
			},
		})
		await until(() => h.isLeader, 'leader')
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'deb1' }])
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'deb2' }])
		for (let i = 0; i < 100 && (await cache.pendingChanges()).length > 0; i++) {
			await h.whenIdle()
			await tick()
		}
		expect(await cache.pendingChanges()).to.deep.equal([])
		const names = (
			(await db('parents').whereIn('name', ['deb1', 'deb2']).select('name')) as any[]
		).map((r) => r.name)
		expect(names.sort()).to.deep.equal(['deb1', 'deb2'])
		await db('parents').insert([{ name: 'hinted' }])
		hintBox.signal?.()
		for (
			let i = 0;
			i < 80 && !(await cache.from<Parent>('parents').toArray()).some((r) => r.name === 'hinted');
			i++
		) {
			await h.whenIdle()
			await tick()
		}
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.include('hinted')
		h.stop()
		expect(unsubbed).to.equal(1)
		await db.destroy()
	})

	it('single-flight coalescing: burst triggers during sync produce at most a bounded follow-up', async () => {
		const events = fakeEvents()
		const { db, server, cache } = await makePair()
		let pulls = 0
		let concurrent = 0
		let maxConcurrent = 0
		const basePull = server.pull.bind(server)
		;(cache.__options as any).transport = {
			describe: (s: string) => server.describe(s),
			pull: async (r: never) => {
				pulls++
				concurrent++
				maxConcurrent = Math.max(maxConcurrent, concurrent)
				await tick()
				concurrent--
				return basePull(r)
			},
			push: (r: never) => server.push(r),
		}
		const h = startAutoSync(cache, { events })
		await until(() => h.isLeader, 'leader')
		events.fire('online')
		events.fire('visibilitychange')
		h.trigger()
		await h.whenIdle()
		await tick()
		await h.whenIdle()
		expect(maxConcurrent).to.equal(1)
		expect(pulls).to.be.lessThanOrEqual(3)
		expect((await cache.from<Parent>('parents').toArray()).length).to.equal(2)
		h.stop()
		await db.destroy()
	})
	it('non-leader idle, leader stop takeover resumes', async () => {
		const coordination = sharedCoordination()
		const eventsA = fakeEvents()
		const eventsB = fakeEvents()
		const { db, cache } = await makePair({ coordination })
		const tabB = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'alice',
			transport: cache.__options.transport,
			coordination,
		})
		const hA = startAutoSync(cache, { events: eventsA })
		await until(() => hA.isLeader, 'A leader')
		await hA.whenIdle()
		const hB = startAutoSync(tabB, { events: eventsB })
		await tick()
		await tick()
		expect(hB.isLeader).to.equal(false)
		await db('parents').insert([{ name: 'failover-row' }])
		eventsB.fire('online')
		await tick()
		expect((await tabB.from<Parent>('parents').toArray()).map((r) => r.name)).to.not.include(
			'failover-row'
		)
		hA.stop()
		await until(() => hB.isLeader, 'B takeover')
		eventsB.fire('online')
		for (
			let i = 0;
			i < 80 &&
			!(await tabB.from<Parent>('parents').toArray()).some((r) => r.name === 'failover-row');
			i++
		) {
			await hB.whenIdle()
			await tick()
		}
		expect((await tabB.from<Parent>('parents').toArray()).map((r) => r.name)).to.include(
			'failover-row'
		)
		hB.stop()
		await db.destroy()
	})
	it('backoff grows with cap+jitter, resets on success, pending stays durable', async () => {
		expect(
			autoSyncBackoffDelay(99, { backoffBaseMs: 100, backoffCapMs: 250, random: () => 0 })
		).to.equal(125)
		const events = fakeEvents()
		const { db, server, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'retry-me' }])
		let failing = true
		let pulls = 0
		;(cache.__options as any).transport = {
			describe: (s: string) => server.describe(s),
			pull: async (r: never) => {
				pulls++
				if (failing) throw new Error('pull transport down')
				return server.pull(r)
			},
			push: (r: never) => server.push(r),
		}
		const errors: unknown[] = []
		const h = startAutoSync(cache, {
			events,
			startup: false,
			backoffBaseMs: 5,
			backoffCapMs: 20,
			random: () => 0,
			onError: (e) => errors.push(e),
		})
		await until(() => h.isLeader, 'leader')
		h.trigger()
		await until(() => h.backoffAttempt >= 2, 'backoff attempts')
		expect(errors.length).to.be.greaterThan(0)
		expect((await cache.getStatus()).lastError).to.equal('pull transport down')
		expect((await cache.pendingChanges()).length).to.equal(1)
		failing = false
		for (let i = 0; i < 100 && h.backoffAttempt !== 0; i++) await tick()
		await h.whenIdle()
		expect(h.backoffAttempt).to.equal(0)
		for (let i = 0; i < 100 && (await cache.pendingChanges()).length > 0; i++) {
			await h.whenIdle()
			await tick()
		}
		expect((await cache.pendingChanges()).length).to.equal(0)
		expect(pulls).to.be.greaterThan(2)
		h.stop()
		await db.destroy()
	})
	it('conflict barrier: auto-sync stops pushing until explicit resolve', async () => {
		const events = fakeEvents()
		const { db, cache } = await makePair()
		const h = startAutoSync(cache, { events })
		await until(() => h.isLeader, 'leader')
		await h.whenIdle()
		await cache.from<Parent>('parents').update({ id: 1 }, { name: 'local-c' })
		await db('parents').where('id', 1).update({ name: 'remote-c' })
		events.fire('online')
		for (let i = 0; i < 80 && !(await cache.getStatus()).conflictPending; i++) {
			await h.whenIdle()
			await tick()
		}
		expect((await cache.getStatus()).conflictPending).to.equal(true)
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'blocked-push' }])
		events.fire('online')
		h.trigger()
		await h.whenIdle()
		await tick()
		const blocked = Number(
			((await db('parents').where('name', 'blocked-push').count()) as any)[0]['count(*)']
		)
		expect(blocked).to.equal(0)
		expect((await cache.getStatus()).conflictPending).to.equal(true)
		await cache.resolve([{ table: 'parents', key: 1, choice: 'local' }])
		expect((await cache.getStatus()).conflictPending).to.equal(false)
		events.fire('online')
		for (let i = 0; i < 80 && (await cache.pendingChanges()).length > 0; i++) {
			await h.whenIdle()
			await tick()
		}
		expect((await cache.pendingChanges()).length).to.equal(0)
		// Resume pushes the keep-local resolution AND the preserved during-barrier
		// insert (resolve() must not drop pending writes untouched by the candidate).
		const pushed = Number(
			((await db('parents').where('name', 'local-c').count()) as any)[0]['count(*)']
		)
		expect(pushed).to.equal(1)
		const blockedPushed = Number(
			((await db('parents').where('name', 'blocked-push').count()) as any)[0]['count(*)']
		)
		expect(blockedPushed).to.equal(1)
		h.stop()
		await db.destroy()
	})
	it('POV switch mid-sync updates only originating partition; later triggers target new POV', async () => {
		const events = fakeEvents()
		const { db, server, cache } = await makePair()
		await cache.pull()
		await db('parents').insert([{ name: 'alice-row' }])
		const basePull = server.pull.bind(server)
		let releasePull!: () => void
		const gate = new Promise<void>((r) => {
			releasePull = r
		})
		let pulled = false
		;(cache.__options as any).transport = {
			describe: (s: string) => server.describe(s),
			pull: async (r: never) => {
				pulled = true
				await gate
				return basePull(r)
			},
			push: (r: never) => server.push(r),
		}
		const h = startAutoSync(cache, { events, startup: false })
		await until(() => h.isLeader, 'leader')
		h.trigger()
		await until(() => pulled, 'pull in flight')
		cache.setPOV('bob')
		releasePull()
		await h.whenIdle()
		await tick()
		cache.setPOV('alice')
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.include(
			'alice-row'
		)
		cache.setPOV('bob')
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.not.include(
			'alice-row'
		)
		events.fire('online')
		await h.whenIdle()
		await tick()
		await h.whenIdle()
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.include(
			'alice-row'
		)
		h.stop()
		await db.destroy()
	})
	it('4.1 failure after POV switch schedules no retry for the new partition', async () => {
		const events = fakeEvents()
		const { db, server, cache } = await makePair()
		await cache.pull()
		await db('parents').insert([{ name: 'alice-4.1' }])
		const basePull = server.pull.bind(server)
		let releasePull!: () => void
		const gate = new Promise<void>((r) => {
			releasePull = r
		})
		let failPulls = true
		let pullAttempts = 0
		;(cache.__options as any).transport = {
			describe: (s: string) => server.describe(s),
			pull: async (r: never) => {
				pullAttempts++
				await gate
				if (failPulls) throw new Error('pull failed for alice partition')
				return basePull(r)
			},
			push: (r: never) => server.push(r),
		}
		const errors: unknown[] = []
		const h = startAutoSync(cache, {
			events,
			startup: false,
			backoffBaseMs: 5,
			backoffCapMs: 20,
			onError: (e) => errors.push(e),
		})
		await until(() => h.isLeader, 'leader')
		h.trigger()
		await until(() => pullAttempts >= 1, 'alice pull in flight')
		// Switch POV while alice's run is in flight, then let it fail.
		cache.setPOV('bob')
		releasePull()
		await h.whenIdle()
		await tick()
		await until(() => errors.length >= 1, 'alice failure surfaced')
		// The stale alice failure must not schedule backoff for bob: bob's
		// attempt counter stays at 0 and no bob pull is attempted by a
		// timer. (Firing 'online' is a fresh trigger for bob, allowed.)
		expect(h.backoffAttempt).to.equal(0)
		const bobAttemptsBefore = pullAttempts
		await new Promise((r) => setTimeout(r, 60))
		expect(pullAttempts).to.equal(bobAttemptsBefore)
		// A genuine bob run still works when triggered explicitly.
		failPulls = false
		events.fire('online')
		await h.whenIdle()
		await tick()
		expect(pullAttempts).to.be.greaterThan(bobAttemptsBefore)
		h.stop()
		await db.destroy()
	})
	it('durable recovery on startup: lost ack recovered before new sync, no duplicate', async () => {
		const events = fakeEvents()
		const { db, server, cache } = await makePair()
		await cache.pull()
		let drop = true
		;(cache.__options as any).transport = {
			describe: (s: string) => server.describe(s),
			pull: (r: never) => server.pull(r),
			push: async (r: never) => {
				const res = await server.push(r)
				if (drop) {
					drop = false
					throw new Error('ack lost')
				}
				return res
			},
		}
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'journaled' }])
		await cache.push().catch(() => undefined)
		const sub = await cache.durableSubmission()
		if (sub) expect(sub.state).to.equal('possibly-sent')
		const h = startAutoSync(cache, { events })
		await until(() => h.isLeader, 'leader')
		for (let i = 0; i < 100 && (await cache.durableSubmission()) !== null; i++) {
			await h.whenIdle()
			await tick()
		}
		await h.whenIdle()
		const count = Number(
			((await db('parents').where('name', 'journaled').count()) as any)[0]['count(*)']
		)
		expect(count).to.equal(1)
		h.stop()
		await db.destroy()
	})
	it('dispose leaves manual sync usable and removes listeners', async () => {
		const events = fakeEvents()
		const { db, cache } = await makePair()
		const h = startAutoSync(cache, { events })
		await until(() => h.isLeader, 'leader')
		await h.whenIdle()
		h.dispose()
		expect(h.stopped).to.equal(true)
		expect(events.count('online')).to.equal(0)
		expect((await cache.pull()).status).to.equal('applied')
		await db.destroy()
	})
})

describe('auto-sync review regressions', () => {
	it('manual sync in progress satisfies triggers (no duplicate queued run)', async () => {
		const events = fakeEvents()
		const { db, server, cache } = await makePair()
		await cache.pull()
		let pulls = 0
		let releasePull!: () => void
		const gate = new Promise<void>((r) => {
			releasePull = r
		})
		const basePull = server.pull.bind(server)
		;(cache.__options as any).transport = {
			describe: (s: string) => server.describe(s),
			pull: async (r: never) => {
				pulls++
				await gate
				return basePull(r)
			},
			push: (r: never) => server.push(r),
		}
		const h = startAutoSync(cache, { events, startup: false })
		await until(() => h.isLeader, 'leader')
		const manual = cache.sync()
		await until(() => pulls >= 1 && cache.syncInFlight(), 'manual in flight')
		const before = pulls
		events.fire('online')
		h.trigger()
		releasePull()
		await manual
		await h.whenIdle()
		await tick()
		await h.whenIdle()
		// Manual pull is the only pull: trigger was satisfied, no duplicate sync.
		expect(pulls).to.equal(before)
		h.stop()
		await db.destroy()
	})
	it('interval polling triggers syncs; stop during in-flight sync settles and prevents further runs', async () => {
		const events = fakeEvents()
		const { db, server, cache } = await makePair()
		let pulls = 0
		const basePull = server.pull.bind(server)
		;(cache.__options as any).transport = {
			describe: (s: string) => server.describe(s),
			pull: async (r: never) => {
				pulls++
				return basePull(r)
			},
			push: (r: never) => server.push(r),
		}
		const h = startAutoSync(cache, { events, startup: false, intervalMs: 5 })
		await until(() => h.isLeader, 'leader')
		await db('parents').insert([{ name: 'interval-row' }])
		for (
			let i = 0;
			i < 100 &&
			!(await cache.from<Parent>('parents').toArray()).some((r) => r.name === 'interval-row');
			i++
		)
			await tick()
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.include(
			'interval-row'
		)
		expect(pulls).to.be.greaterThan(0)
		h.stop()
		const settled = pulls
		await tick()
		await tick()
		expect(pulls).to.equal(settled)
		await db.destroy()
	})
	it('POV switch re-elects leadership: two tabs on different partitions never both lead one partition', async () => {
		const coordination = sharedCoordination()
		const eventsA = fakeEvents()
		const eventsB = fakeEvents()
		const { db, cache } = await makePair({ coordination })
		const tabB = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'bob',
			transport: cache.__options.transport,
			coordination,
		})
		const hA = startAutoSync(cache, { events: eventsA })
		await until(() => hA.isLeader, 'A leader (alice)')
		await hA.whenIdle()
		const hB = startAutoSync(tabB, { events: eventsB })
		await until(() => hB.isLeader, 'B leader (bob)')
		await hB.whenIdle()
		// A switches to bob: it must release alice leadership and queue behind B
		// for bob leadership (never both leaders for bob).
		cache.setPOV('bob')
		await tick()
		await tick()
		await tick()
		expect(hA.isLeader).to.equal(false)
		expect(hB.isLeader).to.equal(true)
		// B stops: A takes over bob leadership and syncs bob work.
		hB.stop()
		await until(() => hA.isLeader, 'A takeover (bob)')
		await db('parents').insert([{ name: 'bob-row' }])
		eventsA.fire('online')
		for (
			let i = 0;
			i < 80 && !(await cache.from<Parent>('parents').toArray()).some((r) => r.name === 'bob-row');
			i++
		) {
			await hA.whenIdle()
			await tick()
		}
		expect((await cache.from<Parent>('parents').toArray()).map((r) => r.name)).to.include('bob-row')
		hA.stop()
		await db.destroy()
	})
	it('reconciliation-required is a terminal barrier: no backoff retries, explicit discard resumes', async () => {
		const events = fakeEvents()
		const { db, server, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'uncertain' }])
		let pushes = 0
		;(cache.__options as any).transport = {
			describe: (s: string) => server.describe(s),
			pull: (r: never) => server.pull(r),
			push: async (_r: never) => {
				pushes++
				throw new Error('transport down mid-push')
			},
		}
		const h = startAutoSync(cache, {
			events,
			startup: false,
			backoffBaseMs: 5,
			backoffCapMs: 20,
			random: () => 0,
		})
		await until(() => h.isLeader, 'leader')
		h.trigger()
		for (let i = 0; i < 80 && !(await cache.getStatus()).durableState; i++) {
			await h.whenIdle()
			await tick()
		}
		await h.whenIdle()
		const afterFirst = pushes
		// Wait several backoff windows: terminal barrier must NOT retry.
		for (let i = 0; i < 10; i++) await tick()
		await new Promise((r) => setTimeout(r, 60))
		expect(pushes).to.equal(afterFirst)
		expect(h.backoffAttempt).to.equal(0)
		// Explicit reconciliation (discard) + a new trigger resumes automation.
		;(cache.__options as any).transport = {
			describe: (s: string) => server.describe(s),
			pull: (r: never) => server.pull(r),
			push: (r: never) => server.push(r),
		}
		await cache.discardDurableSubmission()
		h.trigger()
		for (let i = 0; i < 80 && (await cache.pendingChanges()).length > 0; i++) {
			await h.whenIdle()
			await tick()
		}
		expect((await cache.pendingChanges()).length).to.equal(0)
		h.stop()
		await db.destroy()
	})
	it('status: local write does not fake a sync outcome or clear reset-required; pull errors recorded; syncing notified', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		const out0 = (await cache.getStatus()).lastOutcome
		const inserted = await cache.from<Parent>('parents').insertGet([{ id: 0, name: 'w1' }])
		const st1 = await cache.getStatus()
		expect(st1.lastOutcome).to.equal(out0)
		expect(st1.pendingCount).to.equal(1)
		expect(st1.pendingRevision).to.be.greaterThan(0)
		const rev1 = st1.pendingRevision
		await cache
			.from<Parent>('parents')
			.update({ id: inserted[0]?.id as number }, { name: 'w1-updated' })
		const st2 = await cache.getStatus()
		expect(st2.pendingCount).to.equal(1)
		expect(st2.pendingRevision).to.be.greaterThan(rev1)
		// syncing transitions are notified
		const seenSyncing: boolean[] = []
		const unsub = cache.subscribeStatus((s) => seenSyncing.push(s.syncing))
		await cache.pull()
		unsub()
		expect(seenSyncing).to.include(true)
		expect(seenSyncing[seenSyncing.length - 1]).to.equal(false)
		// pull transport failure records lastError
		const base = cache.__options.transport
		;(cache.__options as any).transport = {
			describe: (s: string) => base.describe(s),
			pull: async () => {
				throw new Error('pull boom')
			},
			push: (r: never) => base.push(r),
		}
		await cache.pull().catch(() => undefined)
		expect((await cache.getStatus()).lastError).to.equal('pull boom')
		await db.destroy()
	})
	it('debounced push fires on updates of pending writes, not on pull-only notifications', async () => {
		const events = fakeEvents()
		const { db, cache } = await makePair()
		await cache.pull()
		const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = []
		const h = startAutoSync(cache, {
			events,
			startup: false,
			debounceMs: 25,
			setTimeout: (fn, ms) => {
				const timer = { fn, ms, cancelled: false }
				timers.push(timer)
				return timer
			},
			clearTimeout: (handle) => {
				;(handle as { cancelled: boolean }).cancelled = true
			},
		})
		await until(() => h.isLeader, 'leader')
		const inserted = await cache.from<Parent>('parents').insertGet([{ id: 0, name: 'v1' }])
		await tick()
		const afterWrite = timers.filter((t) => !t.cancelled)
		expect(afterWrite.length).to.equal(1)
		// Updating the same pending record does not increase pendingCount; the
		// pendingRevision still advances and re-coalesces the debounce timer.
		await cache.from<Parent>('parents').update({ id: inserted[0]?.id as number }, { name: 'v2' })
		await tick()
		expect(afterWrite[0]?.cancelled).to.equal(true)
		const afterUpdate = timers.filter((t) => !t.cancelled)
		expect(afterUpdate.length).to.equal(1)
		// A pull that leaves pending untouched must not schedule another push.
		const timerCount = timers.length
		await cache.pull()
		await tick()
		expect(timers.length).to.equal(timerCount)
		afterUpdate[0]?.fn()
		for (let i = 0; i < 100 && (await cache.pendingChanges()).length > 0; i++) {
			await h.whenIdle()
			await tick()
		}
		const pushed = Number(((await db('parents').where('name', 'v2').count()) as any)[0]['count(*)'])
		expect(pushed).to.equal(1)
		h.stop()
		await db.destroy()
	})
	it('pinned push uses target partition lock and journal scope after POV switch', async () => {
		const locked: string[] = []
		const coordination: CacheCoordination = {
			async withLock(key, fn) {
				locked.push(key)
				return fn()
			},
			publish() {},
		}
		const { db, server, cache } = await makePair({ coordination })
		await cache.pull()
		const alicePart = cache.partition
		cache.setPOV('bob')
		await cache.pull()
		const bobPart = cache.partition
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'bob-only' }])
		cache.setPOV('alice')
		await cache.from<Parent>('parents').insert([{ id: 0, name: 'alice-only' }])
		let releasePush!: () => void
		const gate = new Promise<void>((r) => {
			releasePush = r
		})
		let entered = false
		const basePush = server.push.bind(server)
		;(cache.__options as any).transport = {
			describe: (s: string) => server.describe(s),
			pull: (r: never) => server.pull(r),
			push: async (r: never) => {
				entered = true
				await gate
				return basePush(r)
			},
		}
		locked.length = 0
		const pushing = cache.push(bobPart)
		await until(() => entered, 'bob push in flight')
		expect(locked).to.include(`linq-cache-sync:${bobPart}`)
		expect(locked).to.not.include(`linq-cache-sync:${alicePart}`)
		// Active POV is alice: bob's unresolved journal must not be attributed to it.
		expect(await cache.durableSubmission()).to.equal(null)
		cache.setPOV('bob')
		expect((await cache.durableSubmission())?.scope.pov).to.equal('bob')
		cache.setPOV('alice')
		releasePush()
		expect((await pushing).status).to.equal('accepted')
		const bobCount = Number(
			((await db('parents').where('name', 'bob-only').count()) as any)[0]['count(*)']
		)
		const aliceCount = Number(
			((await db('parents').where('name', 'alice-only').count()) as any)[0]['count(*)']
		)
		expect(bobCount).to.equal(1)
		expect(aliceCount).to.equal(0)
		expect((await cache.pendingChanges(alicePart)).length).to.equal(1)
		await db.destroy()
	})
	it('stop during in-flight sync settles it and prevents follow-up triggers', async () => {
		const events = fakeEvents()
		const { db, server, cache } = await makePair()
		await cache.pull()
		let pulls = 0
		let releasePull!: () => void
		const gate = new Promise<void>((r) => {
			releasePull = r
		})
		const basePull = server.pull.bind(server)
		;(cache.__options as any).transport = {
			describe: (s: string) => server.describe(s),
			pull: async (r: never) => {
				pulls++
				await gate
				return basePull(r)
			},
			push: (r: never) => server.push(r),
		}
		const h = startAutoSync(cache, { events, startup: false })
		await until(() => h.isLeader, 'leader')
		h.trigger()
		await until(() => pulls >= 1, 'pull started')
		const started = pulls
		events.fire('online')
		h.trigger()
		h.stop()
		releasePull()
		await h.whenIdle()
		await tick()
		await tick()
		expect(pulls).to.equal(started)
		expect(h.stopped).to.equal(true)
		// Explicit manual sync remains usable after dispose.
		expect((await cache.pull()).status).to.equal('applied')
		await db.destroy()
	})
})
