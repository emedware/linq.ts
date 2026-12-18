// Deterministic fake-endpoint coverage (add-sheets-cache-adapter):
// setup, restart persistence, pagination stability, whole-batch refusal,
// retries/replay, formula rejection, maintenance expiry, external edits,
// coordinated-CRUD coexistence, RPC + entry boundaries.
import { CacheSyncResetError, type CacheSyncStoreDescriptor } from '@linq.ts/core/cache-sync'
import { expect } from 'chai'
import { createSheetsCacheTransport } from '../src/cache'
import {
	createSheetsCacheRpcHandler,
	SHEETS_CACHE_COMPANION_SHEETS,
	SheetsCacheServer,
} from '../src/cache-server'
import { CoordinatedGoogleSheetsStore } from '../src/coordinated-provider'
import { SheetsCoordinationClient } from '../src/coordination'
import { FakeBatchTransport, FakeScriptLock } from './fake-coordinator'
import { FakeSheetsTransport } from './fake-transport'

const descriptor: CacheSyncStoreDescriptor = {
	storeId: 'fam',
	schemaGeneration: 'v1',
	tables: [
		{ table: 'Parents', keyColumns: ['id'], generatedKeyColumn: 'id' },
		{
			table: 'Children',
			keyColumns: ['id'],
			generatedKeyColumn: 'id',
			foreignKeys: [
				{ columns: ['parentId'], referencesTable: 'Parents', referencesColumns: ['id'] },
			],
		},
	],
}

function makeFake() {
	return new FakeSheetsTransport('ss1', [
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
		{
			tableId: 'c',
			tableName: 'Children',
			sheetTitle: 'ChildrenSheet',
			columns: [
				{ name: 'id', type: 'NUMBER' },
				{ name: 'parentId', type: 'NUMBER' },
				{ name: 'name', type: 'TEXT' },
			],
			rows: [[10, 1, 'Kid1']],
		},
	])
}

/** Human-style edit straight on the grid (bypasses every application writer). */
function humanEdit(
	fake: FakeSheetsTransport,
	sheetId: number,
	row0: number,
	col0: number,
	value: string
) {
	fake.applyNativeBatchForTest([
		{
			updateCells: {
				range: {
					sheetId,
					startRowIndex: row0,
					endRowIndex: row0 + 1,
					startColumnIndex: col0,
					endColumnIndex: col0 + 1,
				},
				rows: [{ values: [{ userEnteredValue: { stringValue: value } }] }],
			},
		},
	] as never)
}

async function makeServer(
	fake = makeFake(),
	opts?: { lock?: FakeScriptLock; batch?: FakeBatchTransport; retainReplayEpochs?: number }
) {
	const lock = opts?.lock ?? new FakeScriptLock()
	const batch = opts?.batch ?? new FakeBatchTransport(fake)
	const companionSheetIds: Record<string, number> = {}
	for (const title of SHEETS_CACHE_COMPANION_SHEETS)
		companionSheetIds[title] = fake.ensureSheetForTest(title, ['h1'])
	const server = new SheetsCacheServer({
		spreadsheetId: 'ss1',
		transport: fake,
		batch,
		lock,
		descriptor,
		companionSheetIds,
		options: { lockTimeoutMs: 50, retention: { retainReplayEpochs: opts?.retainReplayEpochs } },
	})
	await server.setupSheetsCache({
		ensureSheet: (title, headers) => String(fake.ensureSheetForTest(title, [...headers])),
	})
	return { fake, lock, batch, server, companionSheetIds }
}

async function gridNames(fake: FakeSheetsTransport, sheetId: number): Promise<unknown[]> {
	const g = await fake.readGridValues('ss1', {
		sheetId,
		startRowIndex: 0,
		endRowIndex: 50,
		startColumnIndex: 0,
		endColumnIndex: 3,
	})
	return g.values.flat().map((c) => c.effectiveValue)
}

describe('sheets cache adapter (fake endpoint)', () => {
	it('setup is idempotent, advertises participating-apps, captures the initial snapshot', async () => {
		const { server, fake } = await makeServer()
		const again = await server.setupSheetsCache({
			ensureSheet: (title, headers) => String(fake.ensureSheetForTest(title, [...headers])),
		})
		expect(again.observed).to.equal(3)
		const desc = await server.describe('fam')
		expect(desc.cacheable).to.equal(true)
		expect(desc.consistencyScope).to.equal('participating-apps')
		expect(desc.capabilities).to.deep.equal({ pull: true, push: true, pagination: true })
		expect(desc.replay?.supported).to.equal(true)
		const snap = await server.pull({ storeId: 'fam', cursor: null })
		expect(snap.snapshot).to.equal(true)
		expect(snap.rows.map((r) => (r.row as { name: string }).name).sort()).to.deep.equal([
			'Ada',
			'Bob',
			'Kid1',
		])
		expect(await gridNames(fake, 101)).to.include('Ada')
	})

	it('restart: a second endpoint instance uses the same durable state and cursor', async () => {
		const { fake, server, lock, batch } = await makeServer()
		const p1 = await server.pull({ storeId: 'fam', cursor: null })
		humanEdit(fake, 101, 0, 1, 'AdaEdited')
		const server2 = new SheetsCacheServer({
			spreadsheetId: 'ss1',
			transport: fake,
			batch,
			lock,
			descriptor,
			companionSheetIds: Object.fromEntries(
				SHEETS_CACHE_COMPANION_SHEETS.map((t) => [t, fake.ensureSheetForTest(t, ['h1'])])
			),
			options: { lockTimeoutMs: 50 },
		})
		const inc = await server2.pull({ storeId: 'fam', cursor: p1.nextCursor })
		expect(inc.snapshot).to.equal(false)
		expect(inc.changes?.map((c) => (c.row as { name: string } | null)?.name)).to.deep.equal([
			'AdaEdited',
		])
	})

	it('paginated snapshot is immutable across human edits between pages', async () => {
		const { fake, server } = await makeServer()
		const page1 = await server.pull({ storeId: 'fam', cursor: null, pageSize: 2 })
		expect(page1.rows).to.have.length(2)
		expect(page1.pageCursor).to.be.a('string')
		const captured = page1.rows.map((r) => (r.row as { name: string }).name)
		humanEdit(fake, 101, 1, 1, 'BobChanged')
		const page2 = await server.pull({
			storeId: 'fam',
			cursor: null,
			pageCursor: page1.pageCursor,
			pageSize: 2,
		})
		expect(page2.pageCursor).to.equal(undefined)
		const all = [...captured, ...page2.rows.map((r) => (r.row as { name: string }).name)]
		expect(all).to.not.include('BobChanged')
		expect(all.sort()).to.deep.equal(['Ada', 'Bob', 'Kid1'])
		// The change appears on the next incremental pull.
		const inc = await server.pull({ storeId: 'fam', cursor: page2.nextCursor })
		expect(inc.changes?.map((c) => (c.row as { name: string } | null)?.name)).to.deep.equal([
			'BobChanged',
		])
	})

	it('whole-batch refusal: competing pushes from one cursor commit at most one', async () => {
		const { fake, server } = await makeServer()
		const base = await server.pull({ storeId: 'fam', cursor: null })
		const a = await server.push({
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			changes: [
				{
					table: 'Parents',
					key: 1,
					op: 'update',
					row: { id: 1, name: 'A-wins' },
					fields: ['name'],
				},
			],
		})
		expect(a.status).to.equal('accepted')
		const b = await server.push({
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			changes: [
				{
					table: 'Parents',
					key: 1,
					op: 'update',
					row: { id: 1, name: 'B-loses' },
					fields: ['name'],
				},
				{ table: 'Parents', key: 2, op: 'update', row: { id: 2, name: 'Bob2' }, fields: ['name'] },
			],
		})
		expect(b.status).to.equal('refused')
		if (b.status === 'refused') {
			expect(b.conflicts).to.have.length(1)
			expect(b.conflicts[0]?.reason).to.equal('remote-changed')
		}
		const names = await gridNames(fake, 101)
		expect(names).to.not.include('Bob2')
		expect(names).to.not.include('B-loses')
		expect(names).to.include('A-wins')
	})

	it('desired-state no-ops and already-absent deletes succeed explicitly', async () => {
		const { fake, server } = await makeServer()
		const base = await server.pull({ storeId: 'fam', cursor: null })
		// Remote already holds the desired value (external edit after the
		// client's cursor): the push is an explicit desired-state no-op.
		humanEdit(fake, 101, 0, 1, 'AdaDesired')
		const res = await server.push({
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			changes: [
				{
					table: 'Parents',
					key: 1,
					op: 'update',
					row: { id: 1, name: 'AdaDesired' },
					fields: ['name'],
				},
				{ table: 'Parents', key: 999, op: 'delete' },
			],
		})
		expect(res.status).to.equal('accepted')
		if (res.status === 'accepted') {
			expect(res.noOps.map((n) => n.reason).sort()).to.deep.equal([
				'already-absent',
				'desired-state',
			])
			expect(res.affected).to.equal(0)
		}
	})

	it('generated keys: parent/child temp remap commits together; missing FK parent rejects', async () => {
		const { fake, server } = await makeServer()
		const base = await server.pull({ storeId: 'fam', cursor: null })
		const res = await server.push({
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			changes: [
				{
					table: 'Parents',
					key: -1,
					op: 'insert',
					row: { id: -1, name: 'NewParent' },
					creationRequestId: 'cr-parent-1',
				},
				{
					table: 'Children',
					key: -5,
					op: 'insert',
					row: { id: -5, parentId: -1, name: 'NewKid' },
					creationRequestId: 'cr-child-1',
				},
			],
		})
		expect(res.status).to.equal('accepted')
		let nextCursor = ''
		if (res.status === 'accepted') {
			const pm = res.mappings.find((m) => m.table === 'Parents')
			expect(pm?.serverKey).to.be.a('number')
			const kid = res.acceptedRows.find((r) => r.table === 'Children')
			expect(kid).to.be.an('object')
			expect((kid!.row as { parentId: number }).parentId).to.equal(pm?.serverKey)
			nextCursor = res.nextCursor
		}
		expect(await gridNames(fake, 101)).to.include('NewParent')
		let err: unknown
		try {
			await server.push({
				storeId: 'fam',
				referenceCursor: nextCursor,
				changes: [
					{
						table: 'Children',
						key: -9,
						op: 'insert',
						row: { id: -9, parentId: 424242, name: 'Orphan' },
						creationRequestId: 'cr-orphan-1',
					},
				],
			})
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.contain('foreign-key violation')
		expect(await gridNames(fake, 102)).to.not.include('Orphan')
	})

	it('creationRequestId retry returns the original identity; incompatible reuse refuses', async () => {
		const { fake, server } = await makeServer()
		const base = await server.pull({ storeId: 'fam', cursor: null })
		const req = {
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			changes: [
				{
					table: 'Parents',
					key: -1,
					op: 'insert' as const,
					row: { id: -1, name: 'RetryMe' },
					fields: ['id', 'name'],
					creationRequestId: 'cr-retry-1',
				},
			],
		}
		const first = await server.push(req)
		expect(first.status).to.equal('accepted')
		const retry = await server.push(req)
		expect(retry.status).to.equal('accepted')
		if (retry.status === 'accepted') {
			expect(retry.noOps.some((n) => n.reason === 'creation-retry')).to.equal(true)
			expect(retry.mappings[0]?.deleted).to.equal(false)
		}
		expect((await gridNames(fake, 101)).filter((n) => n === 'RetryMe')).to.have.length(1)
		const bad = await server.push({
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			changes: [
				{
					table: 'Parents',
					key: -2,
					op: 'insert',
					row: { id: -2, name: 'Different' },
					fields: ['id', 'name'],
					creationRequestId: 'cr-retry-1',
				},
			],
		})
		expect(bad.status).to.equal('refused')
		if (bad.status === 'refused')
			expect(bad.conflicts[0]?.reason).to.equal('creation-request-reused')
	})

	it('whole-batch replay: same batchRequestId returns the recorded terminal result', async () => {
		const { fake, server } = await makeServer()
		const desc = await server.describe('fam')
		const epoch = desc.replay!.replayEpoch
		const base = await server.pull({ storeId: 'fam', cursor: null })
		const req = {
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			batchRequestId: 'br-1',
			replayEpoch: epoch,
			replayToken: `rpe-${epoch}`,
			changes: [
				{
					table: 'Parents',
					key: -1,
					op: 'insert' as const,
					row: { id: -1, name: 'Replayed' },
					fields: ['id', 'name'],
					creationRequestId: 'cr-replay-1',
				},
			],
		}
		const first = await server.push(req)
		expect(first.status).to.equal('accepted')
		const again = await server.push(req)
		expect(JSON.stringify(again)).to.equal(JSON.stringify(first))
		expect((await gridNames(fake, 101)).filter((n) => n === 'Replayed')).to.have.length(1)
	})

	it('delete-after-insert retry returns the deleted outcome', async () => {
		const { server } = await makeServer()
		const base = await server.pull({ storeId: 'fam', cursor: null })
		const ins = await server.push({
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			changes: [
				{
					table: 'Parents',
					key: -1,
					op: 'insert',
					row: { id: -1, name: 'Ephemeral' },
					fields: ['id', 'name'],
					creationRequestId: 'cr-eph-1',
				},
			],
		})
		expect(ins.status).to.equal('accepted')
		const serverKey = ins.status === 'accepted' ? (ins.mappings[0]?.serverKey as number) : 0
		const del = await server.push({
			storeId: 'fam',
			referenceCursor: ins.status === 'accepted' ? ins.nextCursor : base.nextCursor,
			changes: [{ table: 'Parents', key: serverKey, op: 'delete' }],
		})
		expect(del.status).to.equal('accepted')
		const retry = await server.push({
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			changes: [
				{
					table: 'Parents',
					key: -1,
					op: 'insert',
					row: { id: -1, name: 'Ephemeral' },
					fields: ['id', 'name'],
					creationRequestId: 'cr-eph-1',
				},
			],
		})
		expect(retry.status).to.equal('accepted')
		if (retry.status === 'accepted') expect(retry.mappings[0]?.deleted).to.equal(true)
	})

	it('formula overwrite rejects before mutation; formula effective values are observed', async () => {
		const fake = new FakeSheetsTransport('ss1', [
			{
				tableId: 'p',
				tableName: 'Parents',
				sheetTitle: 'ParentsSheet',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'name', type: 'TEXT' },
					{ name: 'total', type: 'NUMBER' },
				],
				rows: [[1, 'Ada', 10]],
				formulas: [[0, 2, '=A2*10']],
			},
			{
				tableId: 'c',
				tableName: 'Children',
				sheetTitle: 'ChildrenSheet',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'parentId', type: 'NUMBER' },
					{ name: 'name', type: 'TEXT' },
				],
				rows: [],
			},
		])
		const { server } = await makeServer(fake)
		const base = await server.pull({ storeId: 'fam', cursor: null })
		let err: unknown
		try {
			await server.push({
				storeId: 'fam',
				referenceCursor: base.nextCursor,
				changes: [
					{
						table: 'Parents',
						key: 1,
						op: 'update',
						row: { id: 1, name: 'Ada', total: 999 },
						fields: ['total'],
					},
				],
			})
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.contain('formula')
		expect(await gridNames(fake, 101)).to.include(10)
	})

	it('maintenance expiry invalidates old cursors as reset-required; fresh cursors stay valid', async () => {
		const { fake, server } = await makeServer()
		const old = await server.pull({ storeId: 'fam', cursor: null })
		humanEdit(fake, 101, 0, 1, 'Ada2')
		const fresh = await server.pull({ storeId: 'fam', cursor: old.nextCursor })
		expect(fresh.changes?.length).to.equal(1)
		await server.maintain({ retainOps: 0 })
		let err: unknown
		try {
			await server.pull({ storeId: 'fam', cursor: old.nextCursor })
		} catch (e) {
			err = e
		}
		expect(err).to.be.instanceOf(CacheSyncResetError)
		const ok = await server.pull({ storeId: 'fam', cursor: fresh.nextCursor })
		expect(ok.snapshot).to.equal(false)
	})

	it('coordinated ordinary CRUD shares the authority: push detects the intervening change', async () => {
		const { fake, server, lock, batch, companionSheetIds } = await makeServer()
		const base = await server.pull({ storeId: 'fam', cursor: null })
		// Coordinator sharing the cache server's lock + batch instances:
		// one server authority serializes participating CRUD and cache push.
		const { SheetsCoordinator } = await import('../src/coordination-engine')
		const { FakeSyncSheetsTransport } = await import('./fake-coordinator')
		const coordinator = new SheetsCoordinator({
			transport: fake,
			batch,
			syncTransport: new FakeSyncSheetsTransport(fake),
			syncBatch: batch,
			lock,
			allowedSpreadsheetIds: ['ss1'],
			lockTimeoutMs: 50,
		})
		void companionSheetIds
		const store = new CoordinatedGoogleSheetsStore(
			{
				spreadsheetId: 'ss1',
				keys: [{ tableName: 'Parents', keys: ['id'] }],
				coordinator: new SheetsCoordinationClient({
					spreadsheetId: 'ss1',
					transport: { call: (r) => coordinator.handle(r) },
				}),
			},
			fake
		)
		await store.prepareTable('Parents')
		const t = store.table<{ id: number; name: string }>('Parents')
		await t.update({ id: 1 }, { name: 'Crud-1' })
		// The cache push from the old cursor must detect the CRUD change
		// (observed by the scan-before-push publication).
		const res = await server.push({
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			changes: [
				{
					table: 'Parents',
					key: 1,
					op: 'update',
					row: { id: 1, name: 'Push-1' },
					fields: ['name'],
				},
			],
		})
		expect(res.status).to.equal('refused')
		expect(await gridNames(fake, 101)).to.include('Crud-1')
	})

	it('browser client transport round-trips through the RPC handler', async () => {
		const { server } = await makeServer()
		const handler = createSheetsCacheRpcHandler(server)
		const transport = createSheetsCacheTransport({
			transport: { call: (r) => handler(r) },
		})
		const desc = await transport.describe('fam')
		expect(desc.consistencyScope).to.equal('participating-apps')
		const pull = await transport.pull({ storeId: 'fam', cursor: null })
		expect(pull.rows).to.have.length(3)
		const push = await transport.push({
			storeId: 'fam',
			referenceCursor: pull.nextCursor,
			changes: [
				{
					table: 'Parents',
					key: -1,
					op: 'insert',
					row: { id: -1, name: 'ViaRpc' },
					fields: ['id', 'name'],
					creationRequestId: 'cr-rpc-1',
				},
			],
		})
		expect(push.status).to.equal('accepted')
	})

	it('entry points: cache client excludes server/provider graphs; package exports declare both', async () => {
		const { readFileSync } = await import('node:fs')
		const clientSrc = readFileSync(new URL('../src/cache.ts', import.meta.url), 'utf8')
		expect(clientSrc).to.not.match(/from '\.\/cache-server'/)
		expect(clientSrc).to.not.match(/from '\.\/provider'/)
		expect(clientSrc).to.not.contain('AppsScript')
		const serverSrc = readFileSync(new URL('../src/cache-server-entry.ts', import.meta.url), 'utf8')
		expect(serverSrc).to.contain('SheetsCacheServer')
		const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
		for (const name of ['cache', 'cache-server']) {
			const entry = pkg.exports[`./${name}`]
			expect(entry, `./${name}`).to.be.an('object')
			expect(entry.import).to.contain(`dist/${name}`)
			expect(entry.require).to.contain(`dist/${name}`)
			expect(entry.types).to.contain(`dist/${name}`)
		}
		const cacheMod = await import('../src/cache')
		expect(cacheMod).to.have.property('createSheetsCacheTransport')
		expect(cacheMod).to.have.property('maintainSheetsCache')
	})

	describe('sheets cache adapter review regressions', () => {
		it('maintenance reclaims tombstones and advances the cursor floor', async () => {
			const { fake, server, companionSheetIds } = await makeServer()
			const base = await server.pull({ storeId: 'fam', cursor: null })
			const del = await server.push({
				storeId: 'fam',
				referenceCursor: base.nextCursor,
				changes: [{ table: 'Parents', key: 2, op: 'delete' }],
			})
			expect(del.status).to.equal('accepted')
			const tombSheet = companionSheetIds['linq.ts-cache-tombstones']!
			const before = await fake.readWindowForTest(tombSheet, 0, 10, 0, 4)
			expect(before.values.flat().map((c) => c.effectiveValue)).to.include('Parents')
			await server.maintain({ retainOps: 0, retainTombstonesMs: 0 })
			const after = await fake.readWindowForTest(tombSheet, 0, 10, 0, 4)
			const kept = after.values
				.flat()
				.map((c) => c.effectiveValue)
				.filter(Boolean)
			expect(kept).to.not.include('Parents')
			const desc = await server.describe('fam')
			expect(desc.retention?.oldestCursorBoundary ?? 0).to.be.greaterThan(0)
		})

		it('cursor scope mismatches are reset-required (foreign store, schema, auth generation)', async () => {
			const { server } = await makeServer()
			const base = await server.pull({ storeId: 'fam', cursor: null })
			const { encodeCacheSyncCursor, decodeCacheSyncCursor } = await import(
				'@linq.ts/core/cache-sync'
			)
			const p = decodeCacheSyncCursor(base.nextCursor)
			const foreign = encodeCacheSyncCursor({ ...p, storeId: 'other' })
			let e1: unknown
			try {
				await server.pull({ storeId: 'fam', cursor: foreign })
			} catch (e) {
				e1 = e
			}
			expect(e1).to.be.instanceOf(CacheSyncResetError)
			const wrongSchema = encodeCacheSyncCursor({ ...p, schemaGeneration: 'v2' })
			let e2: unknown
			try {
				await server.pull({ storeId: 'fam', cursor: wrongSchema })
			} catch (e) {
				e2 = e
			}
			expect(e2).to.be.instanceOf(CacheSyncResetError)
			const wrongAuth = encodeCacheSyncCursor({ ...p, authGeneration: 'bob' })
			let e3: unknown
			try {
				await server.push({ storeId: 'fam', referenceCursor: wrongAuth, changes: [] })
			} catch (e) {
				e3 = e
			}
			expect(e3).to.be.instanceOf(CacheSyncResetError)
		})

		it('host authorization rejection surfaces before any scan', async () => {
			const fake = makeFake()
			const server = new SheetsCacheServer({
				spreadsheetId: 'ss1',
				transport: fake,
				batch: new FakeBatchTransport(fake),
				lock: new FakeScriptLock(),
				descriptor,
				companionSheetIds: Object.fromEntries(
					SHEETS_CACHE_COMPANION_SHEETS.map((t) => [t, fake.ensureSheetForTest(t, ['h1'])])
				),
				options: { lockTimeoutMs: 50, authorize: () => false },
			})
			let err: unknown
			try {
				await server.pull({ storeId: 'fam', cursor: null })
			} catch (e) {
				err = e
			}
			expect((err as Error).message).to.contain('rejected by host authorization')
		})

		it('setup rejects duplicate keys and damaged companion state explicitly', async () => {
			const dupFake = new FakeSheetsTransport('ss1', [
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
						[1, 'AdaAgain'],
					],
				},
				{
					tableId: 'c',
					tableName: 'Children',
					sheetTitle: 'ChildrenSheet',
					columns: [
						{ name: 'id', type: 'NUMBER' },
						{ name: 'parentId', type: 'NUMBER' },
						{ name: 'name', type: 'TEXT' },
					],
					rows: [],
				},
			])
			const dupServer = new SheetsCacheServer({
				spreadsheetId: 'ss1',
				transport: dupFake,
				batch: new FakeBatchTransport(dupFake),
				lock: new FakeScriptLock(),
				descriptor,
				companionSheetIds: Object.fromEntries(
					SHEETS_CACHE_COMPANION_SHEETS.map((t) => [t, dupFake.ensureSheetForTest(t, ['h1'])])
				),
				options: { lockTimeoutMs: 50 },
			})
			let err: unknown
			try {
				await dupServer.setupSheetsCache({
					ensureSheet: (t, h) => String(dupFake.ensureSheetForTest(t, [...h])),
				})
			} catch (e) {
				err = e
			}
			expect((err as Error).message).to.contain('Duplicate key')

			const { fake, server } = await makeServer()
			const metaSheet = fake.ensureSheetForTest('linq.ts-cache-meta', ['key', 'value'])
			fake.applyNativeBatchForTest([
				{
					updateCells: {
						range: {
							sheetId: metaSheet,
							startRowIndex: 1,
							endRowIndex: 2,
							startColumnIndex: 1,
							endColumnIndex: 2,
						},
						rows: [{ values: [{ userEnteredValue: { stringValue: 'corrupted' } }] }],
					},
				},
			] as never)
			let err2: unknown
			try {
				await server.setupSheetsCache({
					ensureSheet: (t, h) => String(fake.ensureSheetForTest(t, [...h])),
				})
			} catch (e) {
				err2 = e
			}
			expect((err2 as Error).message).to.contain('damaged')
		})

		it('snapshot token expiry signals reset-required', async () => {
			const fake = makeFake()
			const companionSheetIds: Record<string, number> = {}
			for (const title of SHEETS_CACHE_COMPANION_SHEETS)
				companionSheetIds[title] = fake.ensureSheetForTest(title, ['h1'])
			const tiny = new SheetsCacheServer({
				spreadsheetId: 'ss1',
				transport: fake,
				batch: new FakeBatchTransport(fake),
				lock: new FakeScriptLock(),
				descriptor,
				companionSheetIds,
				options: { lockTimeoutMs: 50, retention: { snapshotTtlMs: 1 } },
			})
			await tiny.setupSheetsCache({
				ensureSheet: (t, h) => String(fake.ensureSheetForTest(t, [...h])),
			})
			const tp1 = await tiny.pull({ storeId: 'fam', cursor: null, pageSize: 1 })
			await new Promise((r) => setTimeout(r, 5))
			let err: unknown
			try {
				await tiny.pull({ storeId: 'fam', cursor: null, pageCursor: tp1.pageCursor, pageSize: 1 })
			} catch (e) {
				err = e
			}
			expect(err).to.be.instanceOf(CacheSyncResetError)
		})

		it('expired creation receipt requires explicit reconciliation (never blindly retried)', async () => {
			const { server, fake } = await makeServer()
			const base = await server.pull({ storeId: 'fam', cursor: null })
			const req = {
				storeId: 'fam',
				referenceCursor: base.nextCursor,
				changes: [
					{
						table: 'Parents',
						key: -1,
						op: 'insert' as const,
						row: { id: -1, name: 'Expiring' },
						fields: ['id', 'name'],
						creationRequestId: 'cr-expire-1',
					},
				],
			}
			expect((await server.push(req)).status).to.equal('accepted')
			// Expire the stored receipt (expiresAt cell in the past).
			const receiptsSheet = fake.ensureSheetForTest('linq.ts-cache-receipts', ['h1'])
			const grid = await fake.readWindowForTest(receiptsSheet, 0, 10, 0, 8)
			const rowIdx = grid.values.findIndex((r) => r[2]?.effectiveValue === 'cr-expire-1')
			expect(rowIdx).to.be.greaterThan(0)
			fake.applyNativeBatchForTest([
				{
					updateCells: {
						range: {
							sheetId: receiptsSheet,
							startRowIndex: rowIdx,
							endRowIndex: rowIdx + 1,
							startColumnIndex: 6,
							endColumnIndex: 7,
						},
						rows: [{ values: [{ userEnteredValue: { numberValue: 1 } }] }],
					},
				},
			] as never)
			const retry = await server.push(req)
			expect(retry.status).to.equal('refused')
			if (retry.status === 'refused') expect(retry.conflicts[0]?.reason).to.equal('expired-receipt')
		})

		it('supplied-key inserts persist creation receipts (retry-after-delete, incompatible reuse)', async () => {
			const fake = new FakeSheetsTransport('ss1', [
				{
					tableId: 'p',
					tableName: 'Parents',
					sheetTitle: 'ParentsSheet',
					columns: [
						{ name: 'id', type: 'TEXT' },
						{ name: 'name', type: 'TEXT' },
					],
					rows: [['a', 'Ada']],
				},
			])
			const supplied: CacheSyncStoreDescriptor = {
				storeId: 'fam',
				schemaGeneration: 'v1',
				tables: [{ table: 'Parents', keyColumns: ['id'] }],
			}
			const companionSheetIds: Record<string, number> = {}
			for (const title of SHEETS_CACHE_COMPANION_SHEETS)
				companionSheetIds[title] = fake.ensureSheetForTest(title, ['h1'])
			const server = new SheetsCacheServer({
				spreadsheetId: 'ss1',
				transport: fake,
				batch: new FakeBatchTransport(fake),
				lock: new FakeScriptLock(),
				descriptor: supplied,
				companionSheetIds,
				options: { lockTimeoutMs: 50 },
			})
			await server.setupSheetsCache({
				ensureSheet: (t, h) => String(fake.ensureSheetForTest(t, [...h])),
			})
			const base = await server.pull({ storeId: 'fam', cursor: null })
			const insReq = {
				storeId: 'fam',
				referenceCursor: base.nextCursor,
				changes: [
					{
						table: 'Parents',
						key: 'b',
						op: 'insert' as const,
						row: { id: 'b', name: 'Bee' },
						fields: ['id', 'name'],
						creationRequestId: 'cr-supplied-1',
					},
				],
			}
			expect((await server.push(insReq)).status).to.equal('accepted')
			// Delete it, then retry the original insert: deleted outcome, no re-append.
			const afterIns = await server.pull({ storeId: 'fam', cursor: base.nextCursor })
			const del = await server.push({
				storeId: 'fam',
				referenceCursor: afterIns.nextCursor,
				changes: [{ table: 'Parents', key: 'b', op: 'delete' }],
			})
			expect(del.status).to.equal('accepted')
			const retry = await server.push(insReq)
			expect(retry.status).to.equal('accepted')
			if (retry.status === 'accepted')
				expect(retry.mappings.some((m) => m.deleted === true)).to.equal(true)
			// Incompatible reuse of the same creationRequestId refuses.
			const bad = await server.push({
				storeId: 'fam',
				referenceCursor: base.nextCursor,
				changes: [
					{
						table: 'Parents',
						key: 'c',
						op: 'insert',
						row: { id: 'c', name: 'Different' },
						fields: ['id', 'name'],
						creationRequestId: 'cr-supplied-1',
					},
				],
			})
			expect(bad.status).to.equal('refused')
		})

		it('age-reclaimed tombstone raises the floor: older cursor resets instead of losing the deletion', async () => {
			const { server } = await makeServer()
			const base = await server.pull({ storeId: 'fam', cursor: null })
			const del = await server.push({
				storeId: 'fam',
				referenceCursor: base.nextCursor,
				changes: [{ table: 'Parents', key: 2, op: 'delete' }],
			})
			expect(del.status).to.equal('accepted')
			// Large retainOps (floor stays 0) but zero tombstone age retention:
			// the deletion at the new boundary is reclaimed by age, so the floor
			// must advance past it and the pre-delete cursor must reset-required.
			await server.maintain({ retainOps: 100_000, retainTombstonesMs: 0 })
			let err: unknown
			try {
				await server.pull({ storeId: 'fam', cursor: base.nextCursor })
			} catch (e) {
				err = e
			}
			expect(err).to.be.instanceOf(CacheSyncResetError)
		})

		it('update-only push does not rewrite the receipts sheet', async () => {
			const { fake, server, batch } = await makeServer()
			const base = await server.pull({ storeId: 'fam', cursor: null })
			// Seed a creation receipt via an insert push.
			const ins = await server.push({
				storeId: 'fam',
				referenceCursor: base.nextCursor,
				changes: [
					{
						table: 'Parents',
						key: -1,
						op: 'insert',
						row: { id: -1, name: 'Seeded' },
						fields: ['id', 'name'],
						creationRequestId: 'cr-seed-1',
					},
				],
			})
			expect(ins.status).to.equal('accepted')
			const receiptsSheetId = fake.ensureSheetForTest('linq.ts-cache-receipts', ['h1'])
			void receiptsSheetId
			const callsBefore = batch.calls.length
			const upd = await server.push({
				storeId: 'fam',
				referenceCursor: ins.status === 'accepted' ? ins.nextCursor : base.nextCursor,
				changes: [
					{
						table: 'Parents',
						key: 1,
						op: 'update',
						row: { id: 1, name: 'Ada2' },
						fields: ['name'],
					},
				],
			})
			expect(upd.status).to.equal('accepted')
			// No batchUpdate call may target the receipts sheet in this push.
			const newCalls = batch.calls.slice(callsBefore)
			const hitReceipts = newCalls.some((call) =>
				call.some(
					(r) =>
						(r as { updateCells?: { range?: { sheetId?: number } } }).updateCells?.range
							?.sheetId === receiptsSheetId
				)
			)
			expect(hitReceipts).to.equal(false)
		})

		it('first accepted response is byte-identical to its replay', async () => {
			const { server } = await makeServer()
			const desc = await server.describe('fam')
			const epoch = desc.replay!.replayEpoch
			const base = await server.pull({ storeId: 'fam', cursor: null })
			const req = {
				storeId: 'fam',
				referenceCursor: base.nextCursor,
				batchRequestId: 'br-identical',
				replayEpoch: epoch,
				replayToken: `rpe-${epoch}`,
				changes: [
					{
						table: 'Parents',
						key: -1,
						op: 'insert' as const,
						row: { id: -1, name: 'Identical' },
						fields: ['id', 'name'],
						creationRequestId: 'cr-identical-1',
					},
				],
			}
			const first = await server.push(req)
			const again = await server.push(req)
			expect(JSON.stringify(first)).to.equal(JSON.stringify(again))
		})

		it('authGeneration change on a new endpoint instance resets old cursors', async () => {
			const { fake, server, lock, batch, companionSheetIds } = await makeServer()
			const base = await server.pull({ storeId: 'fam', cursor: null })
			const reScoped = new SheetsCacheServer({
				spreadsheetId: 'ss1',
				transport: fake,
				batch,
				lock,
				descriptor,
				companionSheetIds,
				options: { lockTimeoutMs: 50, authGeneration: 'bob' },
			})
			let err: unknown
			try {
				await reScoped.pull({ storeId: 'fam', cursor: base.nextCursor })
			} catch (e) {
				err = e
			}
			expect(err).to.be.instanceOf(CacheSyncResetError)
		})

		it('namespace isolation: creation receipts do not cross namespaces', async () => {
			const { fake, lock, batch, companionSheetIds } = await makeServer()
			const mk = (ns: string) =>
				new SheetsCacheServer({
					spreadsheetId: 'ss1',
					transport: fake,
					batch,
					lock: lock,
					descriptor,
					companionSheetIds,
					options: { lockTimeoutMs: 50, namespace: ns },
				})
			const alice = mk('alice')
			const bob = mk('bob')
			const base = await alice.pull({ storeId: 'fam', cursor: null })
			const reqFor = (cursor: string) => ({
				storeId: 'fam',
				referenceCursor: cursor,
				changes: [
					{
						table: 'Parents',
						key: -1,
						op: 'insert' as const,
						row: { id: -1, name: 'Scoped' },
						fields: ['id', 'name'],
						creationRequestId: 'cr-ns-1',
					},
				],
			})
			expect((await alice.push(reqFor(base.nextCursor))).status).to.equal('accepted')
			// Bob's namespace has no receipt for cr-ns-1: his identical insert is
			// planned fresh (desired-state against the existing row), not a retry.
			const bobRes = await bob.push(reqFor(base.nextCursor))
			expect(bobRes.status).to.equal('accepted')
			if (bobRes.status === 'accepted')
				expect(bobRes.noOps.some((n) => n.reason === 'creation-retry')).to.equal(false)
		})

		it('concurrent duplicate submissions apply exactly once (lock-serialized)', async () => {
			const { fake, server } = await makeServer()
			const base = await server.pull({ storeId: 'fam', cursor: null })
			const req = {
				storeId: 'fam',
				referenceCursor: base.nextCursor,
				changes: [
					{
						table: 'Parents',
						key: -1,
						op: 'insert' as const,
						row: { id: -1, name: 'OnceOnly' },
						fields: ['id', 'name'],
						creationRequestId: 'cr-concurrent-1',
					},
				],
			}
			// Lock-serialized: exactly one dispatch wins the critical section; the
			// other either recognizes the receipt or reports busy (bounded wait).
			const settled = await Promise.allSettled([server.push(req), server.push(req)])
			const accepted = settled.filter(
				(r) => r.status === 'fulfilled' && (r.value as { status: string }).status === 'accepted'
			)
			expect(accepted.length).to.equal(1)
			// Retry (the recorded outcome if busy): applies exactly once overall.
			const retry = await server.push(req)
			expect(retry.status).to.equal('accepted')
			const names = await gridNames(fake, 101)
			expect(names.filter((n) => n === 'OnceOnly')).to.have.length(1)
		})
	})
})

describe('sheets cache replay retention hardening (harden-sheets-sync-recovery 1.1/1.2)', () => {
	async function expireCell(
		fake: FakeSheetsTransport,
		sheet: string,
		idCol: number,
		id: string,
		expCol: number
	): Promise<void> {
		const sheetId = fake.ensureSheetForTest(sheet, ['h1'])
		const grid = await fake.readWindowForTest(sheetId, 0, 10, 0, 9)
		grid.values.forEach((r, rowIdx) => {
			if (r[idCol]?.effectiveValue === id) {
				fake.applyNativeBatchForTest([
					{
						updateCells: {
							range: {
								sheetId,
								startRowIndex: rowIdx,
								endRowIndex: rowIdx + 1,
								startColumnIndex: expCol,
								endColumnIndex: expCol + 1,
							},
							rows: [{ values: [{ userEnteredValue: { numberValue: 1 } }] }],
						},
					},
				] as never)
			}
		})
	}

	it('1.2 idle-store receipt cleanup: retrying an expired generated-key insert creates no second row', async () => {
		const { fake, server } = await makeServer()
		const desc = await server.describe('fam')
		const epoch = desc.replay!.replayEpoch
		const base = await server.pull({ storeId: 'fam', cursor: null })
		const req = {
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			batchRequestId: 'br-idle-1',
			replayEpoch: epoch,
			replayToken: `rpe-${epoch}`,
			changes: [
				{
					table: 'Parents',
					key: -1,
					op: 'insert' as const,
					row: { id: -1, name: 'IdleOnce' },
					fields: ['id', 'name'],
					creationRequestId: 'cr-idle-1',
				},
			],
		}
		expect((await server.push(req)).status).to.equal('accepted')
		expect((await gridNames(fake, 101)).filter((n) => n === 'IdleOnce')).to.have.length(1)
		// Expire BOTH the creation receipt and the whole-batch receipt, then
		// maintain on an idle store: the cursor floor does not move, but the
		// replay rejection boundary must advance with the reclamation.
		await expireCell(fake, 'linq.ts-cache-receipts', 2, 'cr-idle-1', 6)
		await expireCell(fake, 'linq.ts-cache-batches', 2, 'br-idle-1', 8)
		const policy = await server.maintain({ retainOps: 100_000 })
		const desc2 = await server.describe('fam')
		expect(desc2.replay!.replayEpoch).to.be.greaterThan(epoch)
		expect(desc2.retention!.oldestCursorBoundary).to.equal(policy.oldestCursorBoundary)
		let err: unknown
		try {
			await server.push(req)
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.contain('replay expired')
		expect((await gridNames(fake, 101)).filter((n) => n === 'IdleOnce')).to.have.length(1)
	})

	for (const op of ['update', 'delete'] as const) {
		it(`rejects a reclaimed ${op} receipt inside a multi-epoch retention window`, async () => {
			const { fake, server } = await makeServer(undefined, { retainReplayEpochs: 3 })
			const base = await server.pull({ storeId: 'fam', cursor: null })
			const req = {
				storeId: 'fam',
				referenceCursor: base.nextCursor,
				batchRequestId: `reclaimed-${op}`,
				replayEpoch: 0,
				replayToken: 'rpe-0',
				changes: [
					op === 'update'
						? { table: 'Parents', key: 1, op, row: { id: 1, name: 'Updated' }, fields: ['name'] }
						: { table: 'Parents', key: 2, op },
				],
			}
			expect((await server.push(req)).status).to.equal('accepted')
			await expireCell(fake, 'linq.ts-cache-batches', 2, req.batchRequestId, 8)
			await server.maintain({ retainOps: 100_000 })
			const result = await server.push(req).catch((error: Error) => error)
			expect(result).to.be.instanceOf(Error)
			expect((result as Error).message).to.contain('replay expired')
		})
	}

	it('1.1 older negotiated submission with reclaimed receipts requires reconciliation', async () => {
		const { fake, server } = await makeServer()
		const base = await server.pull({ storeId: 'fam', cursor: null })
		const legacy = {
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			batchRequestId: 'br-legacy-1',
			replayEpoch: 0,
			replayToken: 'rpe-0',
			changes: [
				{
					table: 'Parents',
					key: -1,
					op: 'insert' as const,
					row: { id: -1, name: 'LegacyOnce' },
					fields: ['id', 'name'],
					creationRequestId: 'cr-legacy-1',
				},
			],
		}
		expect((await server.push(legacy)).status).to.equal('accepted')
		await expireCell(fake, 'linq.ts-cache-receipts', 2, 'cr-legacy-1', 6)
		await expireCell(fake, 'linq.ts-cache-batches', 2, 'br-legacy-1', 8)
		await server.maintain({ retainOps: 100_000 })
		let err: unknown
		try {
			await server.push(legacy)
		} catch (e) {
			err = e
		}
		expect((err as Error)?.message ?? '').to.contain('replay expired')
		expect((await gridNames(fake, 101)).filter((n) => n === 'LegacyOnce')).to.have.length(1)
		// Fresh negotiated submissions at the CURRENT epoch still execute.
		const desc = await server.describe('fam')
		const epoch = desc.replay!.replayEpoch
		const fresh = await server.push({
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			batchRequestId: 'br-fresh-1',
			replayEpoch: epoch,
			replayToken: `rpe-${epoch}`,
			changes: [
				{
					table: 'Parents',
					key: -9,
					op: 'insert' as const,
					row: { id: -9, name: 'FreshOnce' },
					fields: ['id', 'name'],
					creationRequestId: 'cr-fresh-1',
				},
			],
		})
		expect(fresh.status).to.equal('accepted')
	})

	it('1.1 interrupted maintenance: boundary published before evidence deletion still rejects replay', async () => {
		const { fake, server, lock, batch, companionSheetIds } = await makeServer()
		const desc = await server.describe('fam')
		const epoch = desc.replay!.replayEpoch
		const base = await server.pull({ storeId: 'fam', cursor: null })
		const req = {
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			batchRequestId: 'br-interrupted-1',
			replayEpoch: epoch,
			replayToken: `rpe-${epoch}`,
			changes: [
				{
					table: 'Parents',
					key: -1,
					op: 'insert' as const,
					row: { id: -1, name: 'Interrupted' },
					fields: ['id', 'name'],
					creationRequestId: 'cr-idle-1',
				},
			],
		}
		expect((await server.push(req)).status).to.equal('accepted')
		await expireCell(fake, 'linq.ts-cache-receipts', 2, 'cr-idle-1', 6)
		await expireCell(fake, 'linq.ts-cache-batches', 2, 'br-interrupted-1', 8)
		// A batch limit of 1 cell blocks every multi-cell publication except
		// the tiny meta boundary write path is also blocked — use a limit
		// that admits the 8-cell meta write but blocks deletion rewrites:
		// instead fail the SECOND native batch via the fake.
		const limited = new SheetsCacheServer({
			spreadsheetId: 'ss1',
			transport: fake,
			batch,
			lock,
			companionSheetIds,
			descriptor,
			options: { lockTimeoutMs: 50 },
		})
		const orig = batch.batchUpdate.bind(batch)
		let calls = 0
		;(batch as { batchUpdate: typeof orig }).batchUpdate = async (sid: string, r: never) => {
			calls++
			if (calls === 2) throw new Error('injected maintenance interruption')
			return orig(sid, r)
		}
		let maintErr: unknown
		try {
			await limited.maintain({ retainOps: 100_000 })
		} catch (e) {
			maintErr = e
		} finally {
			;(batch as { batchUpdate: typeof orig }).batchUpdate = orig
		}
		expect((maintErr as Error)?.message ?? '').to.contain('injected maintenance interruption')
		const desc2 = await limited.describe('fam')
		expect(desc2.replay!.replayEpoch).to.be.greaterThan(epoch)
		let err: unknown
		try {
			await server.push(req)
		} catch (e) {
			err = e
		}
		expect((err as Error)?.message ?? '').to.contain('expired')
		expect((await gridNames(fake, 101)).filter((n) => n === 'Interrupted')).to.have.length(1)
	})

	it('1.1 valid historical result survives after its issuance epoch scrolls out', async () => {
		const { fake, server } = await makeServer()
		const desc = await server.describe('fam')
		const epoch = desc.replay!.replayEpoch
		const base = await server.pull({ storeId: 'fam', cursor: null })
		const req = {
			storeId: 'fam',
			referenceCursor: base.nextCursor,
			batchRequestId: 'br-historical-1',
			replayEpoch: epoch,
			replayToken: `rpe-${epoch}`,
			changes: [
				{
					table: 'Parents',
					key: -1,
					op: 'insert' as const,
					row: { id: -1, name: 'Historical' },
					fields: ['id', 'name'],
					creationRequestId: 'cr-historical-1',
				},
			],
		}
		const first = await server.push(req)
		expect(first.status).to.equal('accepted')
		// Advance the cursor horizon: the boundary moves past the issuance
		// epoch window while the unexpired batch receipt is retained
		// (keepBatches keeps epoch >= floor). The valid historical result
		// must still be returned verbatim ahead of the epoch fallback.
		await server.maintain({ retainOps: 0 })
		const desc2 = await server.describe('fam')
		expect(desc2.replay!.replayEpoch).to.be.greaterThan(epoch)
		const again = await server.push(req)
		expect(JSON.stringify(again)).to.equal(JSON.stringify(first))
		expect((await gridNames(fake, 101)).filter((n) => n === 'Historical')).to.have.length(1)
	})
})
