// Browser-cache recovery + consistency opt-in with the Sheets transport
// (add-sheets-cache-adapter tasks 4.3/5.2): RAM-only candidate state,
// reload rediscovery, whole-batch refusal, pending generations, ID
// remapping, durable replay recognition, participating-apps gate.
import './setup'
import type { CacheSyncStoreDescriptor } from '@linq.ts/core/cache-sync'
import { expect } from 'chai'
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
import { BrowserCachedStore, cachedDbConfig } from '../src/cache-entry'
import { freshDb } from './helpers'

const descriptor: CacheSyncStoreDescriptor = {
	storeId: 'fam',
	schemaGeneration: 'v1',
	tables: [{ table: 'Parents', keyColumns: ['id'], generatedKeyColumn: 'id' }],
}

interface Parent {
	id: number
	name: string
}

async function makePair(opts?: { allow?: boolean }) {
	const fake = new FakeSheetsTransport('ss1', [
		{
			tableId: 'p',
			tableName: 'Parents',
			sheetTitle: 'ParentsSheet',
			columns: [
				{ name: 'id', type: 'NUMBER' },
				{ name: 'name', type: 'TEXT' },
			],
			rows: [[1, 'Ada']],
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
	await server.setupSheetsCache({
		ensureSheet: (title, headers) => String(fake.ensureSheetForTest(title, [...headers])),
	})
	const handler = createSheetsCacheRpcHandler(server)
	const transport = createSheetsCacheTransport({ transport: { call: (r) => handler(r) } })
	const cache = new BrowserCachedStore(cachedDbConfig(freshDb()), descriptor, {
		pov: 'alice',
		transport,
		...(opts?.allow === false ? {} : { allowParticipatingAppConsistency: true }),
	})
	return { fake, server, transport, cache }
}

function humanEdit(fake: FakeSheetsTransport, value: string) {
	fake.applyNativeBatchForTest([
		{
			updateCells: {
				range: {
					sheetId: 101,
					startRowIndex: 0,
					endRowIndex: 1,
					startColumnIndex: 1,
					endColumnIndex: 2,
				},
				rows: [{ values: [{ userEnteredValue: { stringValue: value } }] }],
			},
		},
	] as never)
}

async function gridNames(fake: FakeSheetsTransport): Promise<unknown[]> {
	const g = await fake.readGridValues('ss1', {
		sheetId: 101,
		startRowIndex: 0,
		endRowIndex: 10,
		startColumnIndex: 0,
		endColumnIndex: 2,
	})
	return g.values.flat().map((c) => c.effectiveValue)
}

describe('sheets cache + browser cache (4.3/5.2)', () => {
	it('unacknowledged participating-apps mode refuses push before dispatch; pull still works', async () => {
		const { cache } = await makePair({ allow: false })
		const p = await cache.pull()
		expect(p.status).to.equal('applied')
		await cache.from<Parent>('Parents').insert([{ id: 0, name: 'blocked' }])
		let err: unknown
		try {
			await cache.push()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.contain('allowParticipatingAppConsistency')
		cache.__options.allowParticipatingAppConsistency = true
		expect((await cache.push()).status).to.equal('accepted')
	})

	it('offline insert remaps negative temp id; RAM-only candidate rediscovers after reload', async () => {
		const { fake, cache } = await makePair()
		expect((await cache.pull()).status).to.equal('applied')
		const ins = await cache.from<Parent>('Parents').insertGet([{ id: 0, name: 'offline' }])
		expect(ins[0]!.id).to.be.lessThan(0)
		expect((await cache.push()).status).to.equal('accepted')
		const rows = await cache.from<Parent>('Parents').toArray()
		expect(rows.map((r) => r.name).sort()).to.deep.equal(['Ada', 'offline'])
		expect(rows.find((r) => r.name === 'offline')!.id).to.be.greaterThan(0)
		await cache.from<Parent>('Parents').update({ id: 1 }, { name: 'local-1' })
		humanEdit(fake, 'remote-1')
		expect((await cache.pull()).status).to.equal('conflicted')
		expect(cache.hasCandidate).to.equal(true)
		const reloaded = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'alice',
			transport: cache.__options.transport,
			allowParticipatingAppConsistency: true,
		})
		expect(reloaded.hasCandidate).to.equal(false)
		expect((await reloaded.pull()).status).to.equal('conflicted')
		expect(
			(await reloaded.resolve([{ table: 'Parents', key: 1, choice: 'local' }])).status
		).to.equal('applied')
		expect((await reloaded.push()).status).to.equal('accepted')
	})

	it('lost-ack durable recovery replays without duplicating; later edits survive', async () => {
		const { fake, cache } = await makePair()
		await cache.pull()
		await cache.from<Parent>('Parents').insert([{ id: 0, name: 'durable-1' }])
		const real = cache.__options.transport
		let lostOnce = false
		cache.__options.transport = {
			describe: (s: string) => real.describe(s),
			pull: (r: never) => real.pull(r),
			push: async (r: never) => {
				const res = await real.push(r)
				if (!lostOnce) {
					lostOnce = true
					throw new Error('connection dropped after commit')
				}
				return res
			},
		} as never
		const first = await cache.push()
		expect(first.status).to.equal('reconciliation-required')
		expect((await gridNames(fake)).filter((n) => n === 'durable-1')).to.have.length(1)
		await cache.from<Parent>('Parents').insert([{ id: 0, name: 'later' }])
		const reloaded = new BrowserCachedStore(cache.__config, descriptor, {
			pov: 'alice',
			transport: cache.__options.transport,
			allowParticipatingAppConsistency: true,
		})
		const recovered = await reloaded.recoverDurable()
		expect(recovered.status).to.equal('accepted')
		expect((await reloaded.pendingChanges()).map((p) => p.row?.name)).to.deep.equal(['later'])
		expect((await gridNames(fake)).filter((n) => n === 'durable-1')).to.have.length(1)
	})

	it('push fails closed when describe cannot confirm consistency scope; explicit opt-in proceeds', async () => {
		const calls: unknown[] = []
		const transport = {
			async describe(): Promise<never> {
				throw new Error('describe offline')
			},
			async pull(): Promise<never> {
				throw new Error('pull unused')
			},
			async push(req: unknown) {
				calls.push(req)
				return { status: 'refused' as const, storeId: 'fam', conflicts: [], prePushChanges: [] }
			},
		}
		const cache = new BrowserCachedStore(cachedDbConfig(freshDb()), descriptor, {
			pov: 'alice',
			transport: transport as never,
		})
		await cache.from<Parent>('Parents').insert([{ id: 0, name: 'closed' }])
		let err: unknown
		try {
			await cache.push()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.contain('could not confirm consistency scope')
		expect(calls).to.have.length(0)
		cache.__options.allowParticipatingAppConsistency = true
		const res = await cache.push()
		expect(calls).to.have.length(1)
		expect(res.status).to.not.equal('noop')
	})
})
