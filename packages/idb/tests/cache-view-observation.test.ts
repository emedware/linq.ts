import './setup'
import type { CacheSyncStoreDescriptor } from '@linq.ts/core/cache-sync'
import { from as syncFrom } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-update'
import { watch } from '@linq.ts/core/watch'
import { expect } from 'chai'
import knex, { type Knex } from 'knex'
import { KnexCacheServer, setupCacheTracking } from '../../knex/src/cache-server-entry'
import { startAutoSync } from '../src/cache-auto-entry'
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
async function makePair(opts?: { coordination?: CacheCoordination }) {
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
		pov: 'alice',
		transport: server,
		coordination: opts?.coordination ?? sharedCoordination(),
	})
	return { db, server, cache }
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
async function until(fn: () => boolean, what: string): Promise<void> {
	for (let i = 0; i < 300; i++) {
		if (fn()) return
		await tick()
	}
	throw new Error(`timeout waiting for ${what}`)
}

const eventsDescriptor: CacheSyncStoreDescriptor = {
	storeId: 'events-fam',
	schemaGeneration: 'v1',
	tables: [{ table: 'events', keyColumns: ['id'], generatedKeyColumn: 'id' }],
}
async function makeEventsPair() {
	const db = knex({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
	})
	await db.schema.createTable('events', (t: Knex.TableBuilder) => {
		t.increments('id')
		t.text('at')
	})
	await db('events').insert([{ id: 1, at: '2020-01-01T00:00:00.000Z' }])
	await setupCacheTracking(db, eventsDescriptor)
	const server = new KnexCacheServer(db, eventsDescriptor)
	const cache = new BrowserCachedStore(cachedDbConfig(freshDb()), eventsDescriptor, {
		pov: 'alice',
		transport: server,
		coordination: sharedCoordination(),
	})
	const basePull = server.pull.bind(server)
	const toDate = (row: any) =>
		row && typeof row.at === 'string' ? { ...row, at: new Date(row.at) } : row
	;(cache.__options as any).transport = {
		describe: (s: string) => server.describe(s),
		push: (r: any) => server.push(r),
		pull: async (req: any) => {
			const res: any = await basePull(req)
			if (res.rows) res.rows = res.rows.map((x: any) => ({ ...x, row: toDate(x.row) }))
			if (res.changes) res.changes = res.changes.map((x: any) => ({ ...x, row: toDate(x.row) }))
			return res
		},
	}
	return { db, cache }
}

const valuesDescriptor: CacheSyncStoreDescriptor = {
	storeId: 'values-fam',
	schemaGeneration: 'v1',
	tables: [{ table: 'vals', keyColumns: ['id'], generatedKeyColumn: 'id' }],
}
async function makeValuesPair() {
	const db = knex({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
	})
	await db.schema.createTable('vals', (t: Knex.TableBuilder) => {
		t.increments('id')
		t.text('kind')
		t.text('payload')
	})
	await db('vals').insert([
		{ id: 1, kind: 'regexp', payload: 'abc' },
		{ id: 2, kind: 'arraybuffer', payload: 'abc' },
		{ id: 3, kind: 'dataview', payload: 'abc' },
		{ id: 4, kind: 'blob', payload: 'abc' },
		{ id: 5, kind: 'map', payload: 'abc' },
		{ id: 6, kind: 'set', payload: 'abc' },
		{ id: 7, kind: 'nan', payload: 'nan' },
		{ id: 8, kind: 'infinity', payload: 'inf' },
	])
	await setupCacheTracking(db, valuesDescriptor)
	const server = new KnexCacheServer(db, valuesDescriptor)
	const cache = new BrowserCachedStore(cachedDbConfig(freshDb()), valuesDescriptor, {
		pov: 'alice',
		transport: server,
		coordination: sharedCoordination(),
	})
	const basePull = server.pull.bind(server)
	const decode = (row: any) => {
		if (!row) return row
		let value: unknown
		switch (row.kind) {
			case 'regexp':
				value = new RegExp(row.payload, 'g')
				break
			case 'arraybuffer':
				value = new TextEncoder().encode(row.payload).buffer
				break
			case 'dataview':
				value = new DataView(new TextEncoder().encode(row.payload).buffer)
				break
			case 'blob':
				value = new Blob([row.payload])
				break
			case 'map': {
				const entries: [{ k: number }, string][] = [
					[{ k: 1 }, row.payload === 'reverse' ? 'abc' : row.payload],
					[{ k: 2 }, 'other'],
				]
				value = new Map(row.payload === 'reverse' ? entries.reverse() : entries)
				break
			}
			case 'set':
				value =
					row.payload === 'reverse'
						? new Set([{ v: 2 }, { v: 1 }, 'abc'])
						: new Set([{ v: 1 }, { v: 2 }, row.payload])
				break
			case 'nan':
				value = row.payload === 'nan' ? Number.NaN : Number(row.payload)
				break
			case 'infinity':
				value =
					row.payload === 'inf'
						? Number.POSITIVE_INFINITY
						: row.payload === '-inf'
							? Number.NEGATIVE_INFINITY
							: Number(row.payload)
				break
			default:
				value = row.payload
		}
		return { id: row.id, kind: row.kind, value }
	}
	;(cache.__options as any).transport = {
		describe: (s: string) => server.describe(s),
		push: (r: any) => server.push(r),
		pull: async (req: any) => {
			const res: any = await basePull(req)
			if (res.rows) res.rows = res.rows.map((x: any) => ({ ...x, row: decode(x.row) }))
			if (res.changes) res.changes = res.changes.map((x: any) => ({ ...x, row: decode(x.row) }))
			return res
		},
	}
	return { db, cache }
}

describe('cached store view observation', () => {
	it('rejects one-shot cached operands before enumeration', async () => {
		const { db, cache } = await makePair()
		try {
			let reads = 0
			function* once() {
				reads++
				yield { id: 1, name: 'one' }
			}
			const parents = cache.from<Parent>('parents')
			const joined = parents.join(
				once(),
				(p) => p.id,
				(q) => q.id,
				(p) => p
			)
			expect(() => watch(joined)).to.throw(/one-shot/)
			expect(() => watch(parents.concat(once()))).to.throw(/one-shot/)
			expect(reads).to.equal(0)
		} finally {
			await db.destroy()
		}
	})

	it('tracks derived views, publishes durable local writes, isolates failures and sync status', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		const view = cache
			.from<Parent>('parents')
			.where((p) => p.name !== '')
			.select((p) => ({ id: p.id, name: p.name }))
		const obs = watch(view)
		expect(obs.coverage.dependencies[0]).to.include({ kind: 'cache', table: 'parents' })
		expect(obs.coverage.sources).to.include('local-writes')
		const delivered: { id: number; name: string }[][] = []
		obs.subscribe((rows) => {
			delivered.push(rows)
		})
		let hints = 0
		obs.subscribeDirty(() => hints++)
		await until(() => delivered.length === 1, 'initial delivery')
		expect(delivered).to.deep.equal([
			[
				{ id: 1, name: 'P1' },
				{ id: 2, name: 'P2' },
			],
		])

		await cache.from<Parent>('parents').insert([{ id: 0, name: 'local' }])
		await until(() => delivered.at(-1)?.some((r) => r.name === 'local') === true, 'local delivery')
		expect(hints).to.equal(1)

		// Failed writes do not signal or alter the delivered result.
		const beforeHints = hints
		const beforeDelivery = delivered.length
		let failed = false
		try {
			await cache.from<Parent>('parents').update({ id: 999 }, { name: 'nope' }, { expected: 'one' })
		} catch {
			failed = true
		}
		expect(failed).to.equal(true)
		await tick()
		expect(hints).to.equal(beforeHints)
		expect(delivered).to.have.length(beforeDelivery)

		// Status notifications and no-op pulls are isolated from data signals.
		const statusSeen: number[] = []
		const unsubStatus = cache.subscribeStatus((s) => statusSeen.push(s.pendingCount))
		await cache.getStatus()
		await cache.pull()
		await tick()
		expect(statusSeen.length).to.be.greaterThan(0)
		expect(hints).to.equal(beforeHints)
		expect(delivered).to.have.length(beforeDelivery)
		unsubStatus()
		obs.dispose()
		await db.destroy()
	})

	it('covers pull, reconciliation, replacement, reset and partition switches', async () => {
		const { db, cache } = await makePair()
		const obs = watch(cache.from<Parent>('parents'))
		const delivered: Parent[][] = []
		obs.subscribe((rows) => {
			delivered.push(rows)
		})
		let hints = 0
		obs.subscribeDirty(() => hints++)
		await until(() => delivered.length === 1, 'initial empty delivery')
		expect(delivered).to.deep.equal([[]])

		// Bootstrap pull commits visible rows.
		await cache.pull()
		await until(() => delivered.at(-1)?.length === 2, 'bootstrap delivery')
		expect(hints).to.equal(1)
		expect(delivered.at(-1)!.map((r) => r.name)).to.deep.equal(['P1', 'P2'])

		// Second no-change pull emits no data signal.
		await cache.pull()
		await tick()
		expect(hints).to.equal(1)

		// Incremental pull.
		await db('parents').where('id', 1).update({ name: 'remote-1' })
		await cache.pull()
		await until(
			() => delivered.at(-1)?.find((r) => r.id === 1)?.name === 'remote-1',
			'incremental delivery'
		)
		expect(hints).to.equal(2)
		expect(delivered.at(-1)!.find((r) => r.id === 1)?.name).to.equal('remote-1')

		// Conflicted pull keeps local values; reconciliation decision publishes remote.
		await cache.from<Parent>('parents').update({ id: 2 }, { name: 'local-2' })
		await db('parents').where('id', 2).update({ name: 'remote-2' })
		expect((await cache.pull()).status).to.equal('conflicted')
		await cache.resolve([{ table: 'parents', key: 2, choice: 'remote' }])
		await until(
			() => delivered.at(-1)?.find((r) => r.id === 2)?.name === 'remote-2',
			'remote reconciliation delivery'
		)
		expect(delivered.at(-1)!.find((r) => r.id === 2)?.name).to.equal('remote-2')

		// Replacement reconciliation publishes the supplied row.
		await cache.from<Parent>('parents').update({ id: 2 }, { name: 'local-2b' })
		await db('parents').where('id', 2).update({ name: 'remote-2b' })
		expect((await cache.pull()).status).to.equal('conflicted')
		await cache.resolve([
			{ table: 'parents', key: 2, choice: 'replacement', row: { id: 2, name: 'replaced-2' } },
		])
		await until(
			() => delivered.at(-1)?.find((r) => r.id === 2)?.name === 'replaced-2',
			'replacement delivery'
		)
		expect(delivered.at(-1)!.find((r) => r.id === 2)?.name).to.equal('replaced-2')

		// Partition switch invalidates and changes visible rows.
		const beforeSwitch = delivered.length
		cache.setPOV('bob')
		await until(
			() => delivered.length > beforeSwitch && delivered.at(-1)!.length === 0,
			'pov switch delivery'
		)
		cache.setPOV('alice')
		await until(
			() => delivered.at(-1)?.find((r) => r.id === 2)?.name === 'replaced-2',
			'pov back delivery'
		)
		expect(delivered.at(-1)!.find((r) => r.id === 2)?.name).to.equal('replaced-2')

		// Reset publishes clearing rows.
		await cache.resetPartition()
		await until(() => delivered.at(-1)?.length === 0, 'reset delivery')
		expect(delivered.at(-1)).to.deep.equal([])
		obs.dispose()
		await db.destroy()
	})

	it('host hint leads to exact delivery only after auto-sync commits a visible change', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		const obs = watch(cache.from<Parent>('parents'))
		const delivered: Parent[][] = []
		obs.subscribe((rows) => {
			delivered.push(rows)
		})
		await tick()
		expect(delivered).to.have.length(1)

		let hostSignal: (() => void) | undefined
		const handle = startAutoSync(cache, {
			startup: false,
			events: { addEventListener() {}, removeEventListener() {} },
			isVisible: () => true,
			isOnline: () => true,
			subscribeInvalidations(signal) {
				hostSignal = signal
				return undefined
			},
			coordination: sharedCoordination(),
		})
		await until(() => handle.isLeader, 'auto-sync leadership')
		expect(hostSignal).to.be.a('function')

		// Hint without a visible change: no delivery.
		hostSignal?.()
		await handle.whenIdle()
		await tick()
		expect(delivered).to.have.length(1)

		// Remote commit + host hint: delivery only after the pull commits rows.
		await db('parents').where('id', 1).update({ name: 'auto-remote' })
		hostSignal?.()
		expect(delivered).to.have.length(1)
		await until(
			() => delivered.at(-1)?.find((r) => r.id === 1)?.name === 'auto-remote',
			'auto-sync delivery'
		)
		handle.stop()
		obs.dispose()
		await db.destroy()
	})

	it('tracks explicit join operands and Date-valued remote row updates', async () => {
		const { db, cache } = await makePair()
		await cache.pull()
		const extraArray = [{ id: 1, tag: 'a' }]
		const joined = cache.from<Parent>('parents').join(
			extraArray,
			(p) => p.id,
			(e) => e.id,
			(p, e) => ({ ...p, tag: e?.tag })
		)
		const joinObs = watch(joined)
		expect(joinObs.coverage.dependencies.map((d) => d.kind)).to.include.members(['cache', 'array'])
		expect(joinObs.coverage.complete).to.equal(true)
		const joinedRows: { id: number; name: string; tag?: string }[][] = []
		joinObs.subscribe((rows) => {
			joinedRows.push(rows)
		})
		await until(() => joinedRows.length === 1, 'initial join delivery')
		const extraTable = syncFrom(extraArray) as unknown as {
			update(m: object, p: object): number
		}
		extraTable.update({ id: 1 }, { tag: 'b' })
		await until(() => joinedRows.at(-1)?.[0]?.tag === 'b', 'join operand update delivery')
		const selectManyObs = watch(
			cache.from<Parent>('parents').selectMany((p) => [{ id: p.id }, { id: p.id + 100 }])
		)
		expect(selectManyObs.coverage.complete).to.equal(false)
		expect(selectManyObs.coverage.gaps.some((gap) => gap.includes('selectMany'))).to.equal(true)
		selectManyObs.dispose()
		joinObs.dispose()
		await db.destroy()

		const eventPair = await makeEventsPair()
		await eventPair.cache.pull()
		const eventObs = watch(eventPair.cache.from<{ id: number; at: Date }>('events'))
		let eventHints = 0
		eventObs.subscribeDirty(() => eventHints++)
		const eventRows: { id: number; at: Date }[][] = []
		eventObs.subscribe((rows) => {
			eventRows.push(rows)
		})
		await until(
			() =>
				eventRows.length === 1 &&
				eventRows[0]![0]!.at instanceof Date &&
				eventRows[0]![0]!.at.getUTCFullYear() === 2020,
			'initial date delivery'
		)
		await eventPair.db('events').where('id', 1).update({ at: '2021-06-01T00:00:00.000Z' })
		await eventPair.cache.pull()
		await until(
			() =>
				eventRows.at(-1)?.[0]?.at instanceof Date &&
				eventRows.at(-1)![0]!.at.getUTCFullYear() === 2021,
			'date update delivery'
		)
		expect(eventHints).to.be.greaterThan(0)
		expect(eventObs.dirty).to.equal(true)
		eventObs.dispose()
		await eventPair.db.destroy()
	})

	it('detects structured-clone value updates and ignores unchanged object-key Maps/Sets', async () => {
		const { db, cache } = await makeValuesPair()
		await cache.pull()
		const obs = watch(cache.from<{ id: number; kind: string; value: unknown }>('vals'), {
			snapshot: (r) => ({ ...r }),
			equals: () => false,
		})
		let hints = 0
		obs.subscribeDirty(() => hints++)
		const delivered: { id: number; kind: string; value: unknown }[][] = []
		const errors: unknown[] = []
		obs.subscribe(
			(rows) => {
				delivered.push(rows)
			},
			(error) => errors.push(error)
		)
		await until(
			() => delivered.length === 1 || errors.length > 0,
			'initial structured values delivery'
		)
		expect(errors).to.deep.equal([])
		expect(delivered[0]).to.have.length(8)
		// No-change pull re-clones rows (including object-key Map/Set values) but must not signal.
		await cache.pull()
		await tick()
		expect(hints).to.equal(0)

		for (const id of [5, 6]) {
			await db('vals').where('id', id).update({ payload: 'reverse' })
			await cache.pull()
			await tick()
			expect(hints).to.equal(0)
		}

		const updates: [number, string][] = [
			[1, 'abd'],
			[2, 'abd'],
			[3, 'abd'],
			[4, 'abd'],
			[5, 'abd'],
			[6, 'xyz'],
			[7, '5'],
			[8, '-inf'],
		]
		for (const [id, payload] of updates) {
			await db('vals').where('id', id).update({ payload })
			await cache.pull()
			await tick()
			expect(hints).to.equal(updates.findIndex(([u]) => u === id) + 1)
		}
		await until(
			() =>
				delivered.at(-1)?.find((r) => r.id === 6)?.value instanceof Set &&
				(delivered.at(-1)!.find((r) => r.id === 6)!.value as Set<unknown>).has('xyz'),
			'structured value exact delivery'
		)
		obs.dispose()
		await db.destroy()
	})
})
