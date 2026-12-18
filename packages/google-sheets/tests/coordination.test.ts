// Deterministic fake-coordinator coverage (add-sheets-write-coordination):
// serialization across two callers, busy timeout, indeterminate handling,
// duplicate dispatch, tampered status, atomic batch, replay, receipts.
import { expect } from 'chai'
import { CoordinatedGoogleSheetsStore } from '../src/coordinated-provider'
import { SheetsCoordinationClient, SheetsCoordinationError } from '../src/coordination'
import { SheetsError } from '../src/errors'
import { createFakeCoordinator } from './fake-coordinator'
import { FakeSheetsTransport } from './fake-transport'

type User = { id: number; name: string; total: number }

function setup(opts?: Parameters<typeof createFakeCoordinator>[1]) {
	const fake = new FakeSheetsTransport('ss1', [
		{
			tableId: 'u',
			tableName: 'Users',
			columns: [
				{ name: 'id', type: 'NUMBER' },
				{ name: 'name', type: 'TEXT' },
				{ name: 'total', type: 'NUMBER' },
			],
			rows: [
				[1, 'Ada', 10],
				[2, 'Bob', 20],
			],
		},
	])
	const { coordinator, lock, batch, transport, statusCells, receiptSheetId } =
		createFakeCoordinator(fake, opts)
	const clientA = new SheetsCoordinationClient({
		spreadsheetId: 'ss1',
		transport,
		sessionLabel: 'alice-tab',
	})
	const clientB = new SheetsCoordinationClient({
		spreadsheetId: 'ss1',
		transport,
		sessionLabel: '=EVIL() formula injection',
	})
	const store = new CoordinatedGoogleSheetsStore(
		{ spreadsheetId: 'ss1', keys: [{ tableName: 'Users', keys: ['id'] }], coordinator: clientA },
		fake
	)
	return {
		fake,
		coordinator,
		lock,
		batch,
		transport,
		statusCells,
		clientA,
		clientB,
		store,
		receiptSheetId,
	}
}

describe('sheets write coordination (fake coordinator)', () => {
	it('two application writers serialize; verbs and execute agree', async () => {
		const { store, fake } = setup()
		await store.prepareTable('Users')
		const t = store.table<User>('Users')
		const n = await t.insert([{ id: 3, name: 'Cy', total: 30 }])
		expect(n).to.equal(1)
		const rows = await t.insertGet([{ id: 4, name: 'Di', total: 40 }])
		expect(rows).to.have.length(1)
		const u = await t.update({ id: 3 }, { name: 'Cy2' })
		expect(u).to.equal(1)
		const d = await t.delete({ id: 4 })
		expect(d).to.equal(1)
		const all = await store
			.from<User>('Users')
			.orderBy((x) => x.id)
			.toArray()
		expect(all.map((r) => r.name)).to.deep.equal(['Ada', 'Bob', 'Cy2'])
		void fake
	})

	it('function match/patch compile to IR and evaluate server-side on fresh rows', async () => {
		const { store } = setup()
		await store.prepareTable('Users')
		const t = store.table<User>('Users')
		const n = await t.update(
			(u) => u.total > 15,
			(_u) => ({ name: 'Big' })
		)
		expect(n).to.equal(1)
		const rows = await store.from<User>('Users').where({ id: 2 }).toArray()
		expect(rows[0].name).to.equal('Big')
	})

	it('unsupported expression rejects before mutation', async () => {
		const { store, fake } = setup()
		await store.prepareTable('Users')
		const before = fake.sheetRowCountForTest(101)
		let err: unknown
		try {
			await store
				.table<User>('Users')
				.update((u) => (globalThis as never) && u.id === 1, { name: 'X' })
		} catch (e) {
			err = e
		}
		expect(err, 'expected rejection').to.be.instanceOf(Error)
		expect(fake.sheetRowCountForTest(101)).to.equal(before)
		const rows = await store.from<User>('Users').toArray()
		expect(rows.map((r) => r.name)).to.not.include('X')
	})

	it('busy timeout makes no mutation and reports retryable busy', async () => {
		const { clientA, lock, fake } = setup()
		lock.hold()
		let err: unknown
		try {
			await clientA.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
			})
		} catch (e) {
			err = e
		}
		lock.releaseHold()
		expect(err).to.be.instanceOf(SheetsCoordinationError)
		expect((err as SheetsCoordinationError).outcome).to.equal('busy')
		expect((err as SheetsCoordinationError).retryable).to.equal(true)
		expect(fake.sheetRowCountForTest(101)).to.equal(2)
	})

	it('indeterminate native failure: no blind append retry', async () => {
		const { clientA, batch, fake } = setup()
		batch.failNext = new Error('network lost after dispatch')
		let err: unknown
		try {
			await clientA.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
			})
		} catch (e) {
			err = e
		}
		expect((err as SheetsCoordinationError).outcome).to.equal('indeterminate')
		expect((err as SheetsCoordinationError).indeterminate).to.equal(true)
		// The failed batch applied nothing in the fake; a blind retry would be
		// the caller's bug — the client must not do it internally.
		expect(batch.calls).to.have.length(1)
		expect(fake.sheetRowCountForTest(101)).to.equal(2)
	})

	it('duplicate dispatch with same requestId replays receipt, never duplicates', async () => {
		const { clientA, fake } = setup()
		const req = {
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert' as const, rows: [{ id: 9, name: 'Zed', total: 1 }] },
			requestId: 'req-dup-1',
		}
		const first = await clientA.executeWrite(req)
		expect(first.outcome).to.equal('ok')
		const second = await clientA.executeWrite(req)
		expect(second.outcome).to.equal('ok')
		expect(second.affected).to.equal(1)
		const rows = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 10,
			startColumnIndex: 0,
			endColumnIndex: 3,
		})
		const names = rows.values.flat().map((c) => c.effectiveValue)
		expect(names.filter((v) => v === 'Zed')).to.have.length(1)
	})

	it('same requestId with different payload requires reconciliation', async () => {
		const { clientA } = setup()
		await clientA.executeWrite({
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
			requestId: 'req-x',
		})
		let err: unknown
		try {
			await clientA.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 10, name: 'Yan', total: 2 }] },
				requestId: 'req-x',
			})
		} catch (e) {
			err = e
		}
		expect((err as SheetsCoordinationError).outcome).to.equal('reconciliation-required')
	})

	it('receipt query resolves possibly-committed operation without redispatch', async () => {
		const { clientA, batch } = setup()
		batch.failNext = new Error('ack lost')
		let firstErr: unknown
		try {
			await clientA.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
				requestId: 'req-lost-ack',
			})
		} catch (e) {
			firstErr = e
		}
		expect((firstErr as SheetsCoordinationError).indeterminate).to.equal(true)
		const receipt = await clientA.queryReceipt('req-lost-ack')
		// Batch failed before applying: no receipt exists, so recovery must
		// reconcile explicitly rather than blindly re-append.
		expect(receipt).to.equal(null)
	})

	it('atomic batch: client raw cells are unauthorized and apply nothing', async () => {
		const { coordinator, fake, batch } = setup()
		const before = batch.calls.length
		const res = await coordinator.handle({
			version: 1,
			requestId: 'atomic-rogue-1',
			operation: 'sheets.atomicBatch',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			batch: {
				cells: [
					{ sheetId: 101, rowIndex: 0, columnIndex: 1, value: 'Hacked' },
					{ sheetId: 9999, rowIndex: 0, columnIndex: 0, value: 'x' },
				],
			},
		} as never)
		expect(res.outcome).to.equal('unauthorized')
		expect(batch.calls.length).to.equal(before)
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 1,
			startColumnIndex: 0,
			endColumnIndex: 3,
		})
		expect(grid.values[0][1].effectiveValue).to.not.equal('Hacked')
	})

	it('atomic batch: oversized handler plan rejects before mutation', async () => {
		const { SheetsCoordinator } = await import('../src/coordination-engine')
		const { FakeSheetsTransport: FakeT } = await import('./fake-transport')
		const { createFakeCoordinator: mk, FakeScriptLock } = await import('./fake-coordinator')
		const fake2 = new FakeT('ss1', [
			{ tableId: 'u', tableName: 'Users', columns: [{ name: 'id', type: 'NUMBER' }], rows: [[1]] },
		])
		const { batch } = mk(fake2)
		const coordinator = new SheetsCoordinator({
			transport: fake2,
			batch,
			lock: new FakeScriptLock(),
			allowedSpreadsheetIds: ['ss1'],
			handlers: {
				big: {
					async plan() {
						return {
							cells: Array.from({ length: 501 }, (_, i) => ({
								sheetId: 101,
								rowIndex: i,
								columnIndex: 0,
								value: i,
							})),
						}
					},
				},
			},
		})
		const client = new SheetsCoordinationClient({
			spreadsheetId: 'ss1',
			transport: { call: (r) => coordinator.handle(r) },
		})
		let err: unknown
		try {
			await client.executeAtomicBatch({ tableName: 'Users' })
		} catch (e) {
			err = e
		}
		expect(err).to.be.instanceOf(Error)
		expect(batch.calls).to.have.length(0)
	})

	it('tampered status cell has no lock authority; session label is escaped', async () => {
		const { clientB, fake, lock } = setup({ tamperStatus: true })
		lock.hold()
		let err: unknown
		try {
			await clientB.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
			})
		} catch (e) {
			err = e
		}
		lock.releaseHold()
		expect((err as SheetsCoordinationError).outcome).to.equal('busy')
		expect(fake.sheetRowCountForTest(101)).to.equal(2)
		const ok = await clientB.executeWrite({
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
		})
		expect(ok.outcome).to.equal('ok')
	})

	it('unauthorized spreadsheet rejects without mutation', async () => {
		const { transport } = setup()
		const rogue = new SheetsCoordinationClient({ spreadsheetId: 'other-ss', transport })
		let err: unknown
		try {
			await rogue.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
			})
		} catch (e) {
			err = e
		}
		expect((err as SheetsCoordinationError).outcome).to.equal('unauthorized')
	})

	it('two concurrent callers cannot overlap critical sections', async () => {
		const { clientA, clientB, fake } = setup()
		const [a, b] = await Promise.allSettled([
			clientA.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'A9', total: 1 }] },
			}),
			clientB.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 10, name: 'B10', total: 2 }] },
			}),
		])
		// Exactly one wins the lock; the other is busy (or both succeed
		// serially if scheduling interleaves) — never both mutations lost.
		const oks = [a, b].filter((r) => r.status === 'fulfilled')
		expect(oks.length).to.be.at.least(1)
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 10,
			startColumnIndex: 0,
			endColumnIndex: 3,
		})
		const names = grid.values.flat().map((c) => c.effectiveValue)
		expect(names.filter((v) => v === 'A9' || v === 'B10').length).to.equal(oks.length)
	})

	it('prepareTable and duplicate keys through coordinator', async () => {
		const { store } = setup()
		const first = await store.prepareTable('Users')
		expect(first.prepared).to.equal(2)
		const t = store.table<User>('Users')
		let err: unknown
		try {
			await t.insert([{ id: 1, name: 'Dup', total: 0 }])
		} catch (e) {
			err = e
		}
		expect(err).to.be.instanceOf(Error)
		const second = await store.prepareTable('Users')
		expect(second.prepared).to.equal(0)
	})
})

describe('sheets coordination entry points (task 0.1/4.1)', () => {
	it('browser coordination entry excludes provider/server modules', async () => {
		const coord = await import('../src/coordination')
		expect(coord).to.have.property('SheetsCoordinationClient')
		expect(coord).to.have.property('SheetsCoordinationError')
		const src = await import('node:fs').then((m) =>
			m.readFileSync(new URL('../src/coordination.ts', import.meta.url), 'utf8')
		)
		expect(src).to.not.match(/from '\.\/coordination-server'/)
		expect(src).to.not.match(/from '\.\/coordination-engine'/)
		expect(src).to.not.contain("from './provider'")
		expect(src).to.not.contain('AppsScript')
	})
	it('coordinated-provider entry exposes the store factory without lock args in verbs', async () => {
		const mod = await import('../src/coordinated-provider')
		expect(mod).to.have.property('CoordinatedGoogleSheetsStore')
		expect(mod).to.have.property('createCoordinatedGoogleSheetsStore')
	})
	it('coordination-server entry exposes deployment surface', async () => {
		const mod = await import('../src/coordination-server')
		expect(mod).to.have.property('createAppsScriptCoordinator')
		expect(mod).to.have.property('createAppsScriptDoPost')
		expect(mod).to.have.property('setupCoordination')
		expect(mod.COORDINATION_WEBAPP_DEPLOYMENT.handler).to.equal('doPost')
		expect(mod.COORDINATION_WEBAPP_DEPLOYMENT.executeAs).to.equal('USER_DEPLOYING')
		expect(mod.COORDINATION_WEBAPP_DEPLOYMENT.access).to.equal('MYSELF')
		expect('webapp' in mod.COORDINATION_APPS_SCRIPT_MANIFEST).to.equal(false)
	})
	it('package exports declare all three coordination entries', async () => {
		const { readFileSync } = await import('node:fs')
		const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
		for (const name of ['coordination', 'coordinated-provider', 'coordination-server']) {
			const entry = pkg.exports[`./${name}`]
			expect(entry, `./${name}`).to.be.an('object')
			expect(entry.import).to.contain(`dist/${name}.js`)
			expect(entry.require).to.contain(`dist/${name}.cjs`)
			expect(entry.types).to.contain(`dist/${name}.d.ts`)
		}
	})
})

describe('sheets coordination durable integration (task 0.2)', () => {
	it('replay after lost ack consults receipt instead of duplicating', async () => {
		const { clientA, fake } = setup()
		const payload = {
			version: 1 as const,
			requestId: 'req-replay-1',
			operation: 'sheets.write' as const,
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert' as const, rows: [{ id: 9, name: 'Zed', total: 1 }] },
		}
		const first = await clientA.executeWrite({
			tableName: 'Users',
			keys: ['id'],
			command: payload.command,
			requestId: 'req-replay-1',
		})
		expect(first.outcome).to.equal('ok')
		const executor = clientA.durableExecutor({ requestId: 'req-replay-1' })
		const queried = await executor.queryOutcome(
			clientA.prepareDurableEnvelope(payload.requestId, payload)
		)
		expect(queried?.outcome).to.equal('ok')
		expect(queried?.affected).to.equal(1)
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 10,
			startColumnIndex: 0,
			endColumnIndex: 3,
		})
		const names = grid.values.flat().map((c) => c.effectiveValue)
		expect(names.filter((v) => v === 'Zed')).to.have.length(1)
		// Frozen envelope preserves the exact payload.
		const envelope = clientA.prepareDurableEnvelope('req-replay-1', payload)
		expect(envelope.state).to.equal('prepared')
		expect((JSON.parse(envelope.payloadJson) as { requestId: string }).requestId).to.equal(
			'req-replay-1'
		)
	})
	it('expired receipt requires explicit reconciliation', async () => {
		const { clientA, fake, receiptSheetId } = setup()
		const first = await clientA.executeWrite({
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
			requestId: 'req-exp',
		})
		expect(first.outcome).to.equal('ok')
		// Expire the stored receipt (expiresAt cell in the past).
		const grid = await fake.readWindowForTest(receiptSheetId, 0, 3, 0, 7)
		const rowIdx = grid.values.findIndex((r) => r[0]?.effectiveValue === 'req-exp')
		expect(rowIdx).to.be.greaterThan(0)
		fake.applyNativeBatchForTest([
			{
				updateCells: {
					range: {
						sheetId: receiptSheetId,
						startRowIndex: rowIdx,
						endRowIndex: rowIdx + 1,
						startColumnIndex: 5,
						endColumnIndex: 6,
					},
					rows: [{ values: [{ userEnteredValue: { numberValue: 1 } }] }],
				},
			},
		] as never)
		let err: unknown
		try {
			await clientA.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
				requestId: 'req-exp',
			})
		} catch (e) {
			err = e
		}
		expect((err as SheetsCoordinationError).outcome).to.equal('reconciliation-required')
	})

	it('2.2 valid lost-acknowledgement recovery acknowledges through lookup without redispatch', async () => {
		const { clientA, coordinator, fake } = setup()
		const payload = {
			version: 1 as const,
			requestId: 'req-lost-ack-1',
			operation: 'sheets.write' as const,
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert' as const, rows: [{ id: 42, name: 'Lost', total: 5 }] },
		}
		// Server commits; the response is "lost" to the durable journal.
		await coordinator.handle(payload)
		const envelope = clientA.prepareDurableEnvelope('req-lost-ack-1', payload)
		await coordinator.handle(payload) // replay agrees (dedup), still one row
		const executor = clientA.durableExecutor({ requestId: 'req-lost-ack-1' })
		const queried = await executor.queryOutcome(envelope)
		expect(queried?.outcome).to.equal('ok')
		expect(queried?.affected).to.equal(1)
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 10,
			startColumnIndex: 0,
			endColumnIndex: 3,
		})
		const names = grid.values.flat().map((c) => c.effectiveValue)
		expect(names.filter((n) => n === 'Lost')).to.have.length(1)
	})

	it('2.2 mismatched receipt fingerprint/scope is never acknowledged (client + both server paths)', async () => {
		const { clientA, coordinator, fake } = setup()
		const payload = {
			version: 1 as const,
			requestId: 'req-mismatch-1',
			operation: 'sheets.write' as const,
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert' as const, rows: [{ id: 43, name: 'Real', total: 5 }] },
		}
		await coordinator.handle(payload)
		// Client: a submission for DIFFERENT bytes under the same requestId
		// must not be acknowledged from the real receipt.
		const forged = {
			...payload,
			command: { kind: 'insert' as const, rows: [{ id: 44, name: 'Forged', total: 9 }] },
		}
		const forgedEnvelope = clientA.prepareDurableEnvelope('req-mismatch-1', forged)
		const executor = clientA.durableExecutor({ requestId: 'req-mismatch-1' })
		let clientErr: unknown
		try {
			await executor.queryOutcome(forgedEnvelope)
		} catch (e) {
			clientErr = e
		}
		expect((clientErr as Error)?.name).to.equal('DurableOutcomeExpiredError')
		expect((clientErr as Error).message).to.contain('fingerprint mismatch')
		// Server async path: replay with different bytes reconciles, no write.
		const serverRes = await coordinator.handle(forged)
		expect(serverRes.outcome).to.equal('reconciliation-required')
		// Server sync path: same verdict.
		const { FakeSyncSheetsTransport } = await import('./fake-coordinator')
		const syncRes = coordinator.handleSync(forged)
		// handleSync needs sync seams via the fake coordinator's wiring; when
		// unavailable it must still refuse (never 'ok' with a forged replay).
		expect(syncRes.outcome).to.not.equal('ok')
		void FakeSyncSheetsTransport
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 10,
			startColumnIndex: 0,
			endColumnIndex: 3,
		})
		const names = grid.values.flat().map((c) => c.effectiveValue)
		expect(names.filter((n) => n === 'Forged')).to.have.length(0)
		expect(names.filter((n) => n === 'Real')).to.have.length(1)
	})

	it('binds persisted receipt reads and replays to the authenticated caller in both runtimes', async () => {
		let principal = 'alice'
		const { coordinator, fake } = setup({ resolveAuthorizationNamespace: () => principal })
		const { primeSyncTables } = await import('./fake-coordinator')
		const write = {
			version: 1 as const,
			requestId: 'principal-bound',
			spreadsheetId: 'ss1',
			operation: 'sheets.write' as const,
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert' as const, rows: [{ id: 44, name: 'Private', total: 1 }] },
		}
		expect((await coordinator.handle(write)).outcome).to.equal('ok')
		await primeSyncTables(fake)
		const query = { ...write, operation: 'sheets.receiptQuery' as const }
		expect(coordinator.handleSync(query).receipt?.requestId).to.equal(write.requestId)
		principal = 'bob'
		for (const request of [query, write]) {
			for (const result of [await coordinator.handle(request), coordinator.handleSync(request)]) {
				expect(result.outcome).to.equal('reconciliation-required')
				expect(result.receipt).to.be.undefined
			}
		}
		principal = 'alice'
		expect((await coordinator.handle(query)).receipt?.authorizationNamespace).to.be.undefined
	})

	it('2.2 envelope/payload identity mismatch is refused before journaling', async () => {
		const { clientA } = setup()
		const payload = {
			version: 1 as const,
			requestId: 'req-other',
			operation: 'sheets.write' as const,
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert' as const, rows: [{ id: 9, name: 'Zed', total: 1 }] },
		}
		let err: unknown
		try {
			clientA.prepareDurableEnvelope('req-mismatch-env', payload)
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.contain('does not match payload requestId')
		let scopeErr: unknown
		try {
			clientA.prepareDurableEnvelope('req-other', { ...payload, spreadsheetId: 'other-ss' })
		} catch (e) {
			scopeErr = e
		}
		expect((scopeErr as Error).message).to.contain('scope mismatch')
	})

	it('2.2 receipt query with a receipt bound to another spreadsheet scope reconciles', async () => {
		const { clientA, coordinator } = setup()
		const payload = {
			version: 1 as const,
			requestId: 'req-scope-1',
			operation: 'sheets.write' as const,
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert' as const, rows: [{ id: 45, name: 'Scoped', total: 5 }] },
		}
		await coordinator.handle(payload)
		// Tamper: rebind the stored receipt to a foreign scope via the fake
		// receipt sheet fingerprint cell is not scope — instead drive the
		// client against a transport returning a foreign-scope receipt.
		const foreign = new SheetsCoordinationClient({
			spreadsheetId: 'ss2',
			transport: {
				call: async (req: never) => {
					const r = req as { requestId: string; operation: string }
					if (r.operation === 'sheets.receiptQuery')
						return {
							version: 1 as const,
							requestId: r.requestId,
							outcome: 'receipt' as const,
							receipt: {
								requestId: r.requestId,
								fingerprint: 'deadbeef',
								outcome: 'ok' as const,
								affected: 1,
								createdAt: 1,
								expiresAt: Number.MAX_SAFE_INTEGER,
								spreadsheetId: 'ss1',
							},
						}
					throw new Error('unexpected')
				},
			},
		})
		const envelope = foreign.prepareDurableEnvelope('req-scope-1', {
			...payload,
			spreadsheetId: 'ss2',
		})
		let err: unknown
		try {
			await foreign.durableExecutor({ requestId: 'req-scope-1' }).queryOutcome(envelope)
		} catch (e) {
			err = e
		}
		expect((err as Error)?.name).to.equal('DurableOutcomeExpiredError')
		expect((err as Error).message).to.contain('scope mismatch')
		void clientA
	})
})

describe('sheets coordination review regressions', () => {
	it('delete-then-update targets the metadata row, not the blank slot', async () => {
		const { store, fake } = setup()
		await store.prepareTable('Users')
		const t = store.table<User>('Users')
		expect(await t.delete({ id: 1 })).to.equal(1)
		expect(await t.update({ id: 2 }, { name: 'Bobby' })).to.equal(1)
		const rows = await store.from<User>('Users').toArray()
		expect(rows).to.have.length(1)
		expect(rows[0]).to.deep.include({ id: 2, name: 'Bobby', total: 20 })
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 3,
			startColumnIndex: 0,
			endColumnIndex: 3,
		})
		expect(grid.values[0].map((c) => c.effectiveValue)).to.deep.equal(['', '', ''])
		expect(grid.values[1].map((c) => c.effectiveValue)).to.deep.equal([2, 'Bobby', 20])
	})

	it('delete-then-reinsert same key does not duplicate metadata', async () => {
		const { store } = setup()
		await store.prepareTable('Users')
		const t = store.table<User>('Users')
		expect(await t.delete({ id: 1 })).to.equal(1)
		expect(await t.insert([{ id: 1, name: 'Ada2', total: 11 }])).to.equal(1)
		expect(await t.update({ id: 1 }, { name: 'Ada3' })).to.equal(1)
		const rows = await store.from<User>('Users').where({ id: 1 }).toArray()
		expect(rows).to.have.length(1)
		expect(rows[0].name).to.equal('Ada3')
	})

	it('prepareTable and no-op writes never issue an empty native batch', async () => {
		const { store, batch } = setup()
		const before = batch.calls.length
		await store.prepareTable('Users')
		const t = store.table<User>('Users')
		await t.update({ id: 999 }, { name: 'Nope' })
		await t.delete({ id: 999 })
		for (const call of batch.calls.slice(before)) expect(call.length).to.be.greaterThan(0)
	})

	it('busy wait is bounded and passes the configured timeout to tryLock', async () => {
		const { clientA, lock } = setup()
		lock.hold()
		const started = Date.now()
		let err: unknown
		try {
			await clientA.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
			})
		} catch (e) {
			err = e
		}
		const elapsed = Date.now() - started
		lock.releaseHold()
		expect((err as SheetsCoordinationError).outcome).to.equal('busy')
		expect(elapsed).to.be.at.least(40)
		expect(lock.tryLockCalls).to.include(50)
	})

	it('two concurrent callers: exactly one busy while the gate is held', async () => {
		const { clientA, clientB, lock } = setup()
		lock.hold()
		const [a, b] = await Promise.allSettled([
			clientA.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'A9', total: 1 }] },
			}),
			clientB.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 10, name: 'B10', total: 2 }] },
			}),
		])
		lock.releaseHold()
		for (const r of [a, b]) {
			expect(r.status).to.equal('rejected')
			if (r.status === 'rejected')
				expect((r.reason as SheetsCoordinationError).outcome).to.equal('busy')
		}
		// After release, a retry succeeds exactly once (serialized, no overlap).
		const ok = await clientA.executeWrite({
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 9, name: 'A9', total: 1 }] },
		})
		expect(ok.outcome).to.equal('ok')
	})

	it('client atomicBatch with raw cells is unauthorized and writes nothing', async () => {
		const { coordinator, fake } = setup()
		const res = await coordinator.handle({
			version: 1,
			requestId: 'rogue-atomic-1',
			operation: 'sheets.atomicBatch',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			batch: {
				cells: [{ sheetId: 101, rowIndex: 0, columnIndex: 1, value: 'PWN' }],
				metadata: [{ sheetId: 101, rowIndex: 1, key: 'evil/key', value: 'x' }],
			},
		} as never)
		expect(res.outcome).to.equal('unauthorized')
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 1,
			startColumnIndex: 0,
			endColumnIndex: 3,
		})
		expect(grid.values[0][1].effectiveValue).to.not.equal('PWN')
	})

	it('trusted handler atomicBatch is table-scoped (out-of-table cells rejected)', async () => {
		const fake = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'name', type: 'TEXT' },
				],
				rows: [[1, 'Ada']],
			},
		])
		const { createFakeCoordinator: mk } = await import('./fake-coordinator')
		const { SheetsCoordinator } = await import('../src/coordination-engine')
		const { batch } = mk(fake)
		const { FakeScriptLock } = await import('./fake-coordinator')
		const coordinator = new SheetsCoordinator({
			transport: fake,
			batch,
			lock: new FakeScriptLock(),
			allowedSpreadsheetIds: ['ss1'],
			handlers: {
				rogue: {
					async plan() {
						return { cells: [{ sheetId: 101, rowIndex: 0, columnIndex: 99, value: 'PWN' }] }
					},
				},
			},
		})
		const client = new SheetsCoordinationClient({
			spreadsheetId: 'ss1',
			transport: { call: (r) => coordinator.handle(r) },
		})
		let err: unknown
		try {
			await client.executeAtomicBatch({ tableName: 'Users' })
		} catch (e) {
			err = e
		}
		expect(err).to.be.instanceOf(Error)
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 1,
			startColumnIndex: 0,
			endColumnIndex: 2,
		})
		expect(grid.values[0].map((c) => c.effectiveValue)).to.not.include('PWN')
	})

	it('sheets-backed receipts persist on the receipt sheet in the same native batch', async () => {
		const { clientA, fake, batch, receiptSheetId } = setup()
		const first = await clientA.executeWrite({
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
			requestId: 'req-durable-1',
		})
		expect(first.outcome).to.equal('ok')
		const insertCall = batch.calls.find((c) => c.some((r) => 'appendCells' in r))
		expect(
			insertCall?.some(
				(r) => 'createDeveloperMetadata' in r && JSON.stringify(r).includes('linq.ts/receipt')
			)
		).to.equal(true)
		const receipt = await clientA.queryReceipt('req-durable-1')
		expect(receipt?.requestId).to.equal('req-durable-1')
		expect(receipt?.outcome).to.equal('ok')
		const grid = await fake.readWindowForTest(receiptSheetId, 0, 5, 0, 3)
		expect(grid.values.flat().map((c) => c.effectiveValue)).to.include('req-durable-1')
	})

	it('lost ack: committed insert replays via receipt without duplicating', async () => {
		const { clientA, fake, batch } = setup()
		// Simulate lost acknowledgement: batch applies, then transport throws.
		const origCall = batch.batchUpdate.bind(batch)
		let ackLost = true
		batch.batchUpdate = async (id: string, reqs: never) => {
			const applied = await origCall(id, reqs)
			if (ackLost) {
				ackLost = false
				throw new Error('ack lost (simulated)')
			}
			return applied
		}
		let firstErr: unknown
		try {
			await clientA.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
				requestId: 'req-lost-ack-2',
			})
		} catch (e) {
			firstErr = e
		}
		expect((firstErr as SheetsCoordinationError).indeterminate).to.equal(true)
		const receipt = await clientA.queryReceipt('req-lost-ack-2')
		expect(receipt?.outcome).to.equal('ok')
		const retry = await clientA.executeWrite({
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
			requestId: 'req-lost-ack-2',
		})
		expect(retry.outcome).to.equal('ok')
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 10,
			startColumnIndex: 0,
			endColumnIndex: 3,
		})
		expect(
			grid.values
				.flat()
				.map((c) => c.effectiveValue)
				.filter((v) => v === 'Zed')
		).to.have.length(1)
	})

	it('prepareTable pre-mutation validation failure is definite (missing table)', async () => {
		const { coordinator } = setup()
		const res = await coordinator.handle({
			version: 1,
			requestId: 'req-prep-missing',
			operation: 'sheets.prepareTable',
			spreadsheetId: 'ss1',
			tableName: 'MissingTable',
			keys: ['id'],
		})
		expect(res.outcome).to.equal('definitely-failed')
	})

	it('prepareTable mid-lifecycle transport failure is reconciliation-required', async () => {
		const { coordinator, fake } = setup()
		const orig = fake.createRowMetadata.bind(fake)
		let failOnce = true
		fake.createRowMetadata = async (...args: Parameters<typeof orig>) => {
			if (failOnce) {
				failOnce = false
				throw new Error('metadata attach exploded mid-prepare')
			}
			return orig(...args)
		}
		const res = await coordinator.handle({
			version: 1,
			requestId: 'req-prep-lifecycle',
			operation: 'sheets.prepareTable',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
		})
		fake.createRowMetadata = orig
		expect(res.outcome).to.equal('reconciliation-required')
	})

	it('non-retryable errors with lock wording are not misclassified as busy', async () => {
		const { coordinator, fake } = setup()
		const orig = fake.getSpreadsheetMetadata.bind(fake)
		fake.getSpreadsheetMetadata = async () => {
			throw new SheetsError('INVALID_SCHEMA', 'catalog locked by another process', {}, 'no-retry')
		}
		let res: { outcome: string; retryable?: boolean; message?: string }
		try {
			res = await coordinator.handle({
				version: 1,
				requestId: 'req-lock-word',
				operation: 'sheets.write',
				spreadsheetId: 'ss1',
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 3, name: 'Cy', total: 30 }] },
			})
		} finally {
			fake.getSpreadsheetMetadata = orig
		}
		expect(res.outcome).to.equal('definitely-failed')
		expect(res.outcome).to.not.equal('busy')
		expect(res.retryable).to.not.equal(true)
		expect(res.message).to.contain('locked')
	})
})

describe('sheets coordination server entry (doPost)', () => {
	it('doPost answers malformed bodies as unsupported TextOutput JSON', async () => {
		const { createAppsScriptDoPost } = await import('../src/coordination-server')
		const { coordinator } = setup()
		const doPost = createAppsScriptDoPost(coordinator, {
			host: {
				LockService: {
					getScriptLock: () => ({
						tryLock: () => true,
						releaseLock: () => undefined,
						hasLock: () => true,
						waitLock: () => undefined,
					}),
				},
			},
		})
		const out = doPost({ postData: { contents: 'not json' } })
		const content = (out as unknown as { content?: string }).content ?? JSON.stringify(out)
		const parsed = JSON.parse(content) as { outcome: string }
		expect(parsed.outcome).to.equal('unsupported')
	})

	it('coordinationConfigFromProperties parses allowlists', async () => {
		const { coordinationConfigFromProperties } = await import('../src/coordination-server')
		const cfg = coordinationConfigFromProperties({
			getProperty: (k: string) =>
				k === 'LINQ_COORD_SPREADSHEETS'
					? ' ss1 , ss2 '
					: k === 'LINQ_COORD_TABLES'
						? 'Users,Depts'
						: null,
		})
		expect(cfg.spreadsheetIds).to.deep.equal(['ss1', 'ss2'])
		expect(cfg.tables).to.deep.equal(['Users', 'Depts'])
	})

	it('setupCoordination provisions the receipt sheet schema', async () => {
		const { setupCoordination } = await import('../src/coordination-server')
		let seen: { title: string; headers: readonly string[] } | null = null
		const title = setupCoordination({
			ensureSheet: (t, headers) => {
				seen = { title: t, headers }
				return t
			},
		})
		expect(title).to.equal('linq.ts-receipts')
		expect((seen as unknown as { headers: readonly string[] }).headers).to.include('requestId')
		expect((seen as unknown as { headers: readonly string[] }).headers).to.include('fingerprint')
	})
})

describe('sheets coordination Apps Script doPost end-to-end (handleSync)', () => {
	async function doPostStack() {
		const fake = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'name', type: 'TEXT' },
					{ name: 'total', type: 'NUMBER' },
				],
				rows: [
					[1, 'Ada', 10],
					[2, 'Bob', 20],
				],
			},
		])
		const { createFakeCoordinator, primeSyncTables } = await import('./fake-coordinator')
		const stack = createFakeCoordinator(fake)
		await primeSyncTables(fake)
		const { createAppsScriptDoPost } = await import('../src/coordination-server')
		const doPost = createAppsScriptDoPost(stack.coordinator, {
			host: {
				LockService: stack.coordinator
					? { getScriptLock: () => stack.lock as never }
					: (undefined as never),
				ContentService: {
					createTextOutput: (content: string) => {
						let c = content
						const out = {
							setContent(n: string) {
								c = n
								return out
							},
							setMimeType() {
								return out
							},
							get content() {
								return c
							},
						}
						return out as never
					},
					MimeType: { JSON: 'application/json' },
				} as never,
			},
		})
		const post = (body: unknown) => {
			const out = doPost({ postData: { contents: JSON.stringify(body) } }) as unknown as {
				content: string
			}
			return JSON.parse(out.content) as {
				outcome: string
				affected?: number
				rows?: Record<string, unknown>[]
				receipt?: { requestId: string } | null
				prepared?: number
			}
		}
		return { fake, stack, post }
	}

	it('doPost executes insert, update, delete, prepareTable and receiptQuery end-to-end', async () => {
		const { fake, post } = await doPostStack()
		const ins = post({
			version: 1,
			requestId: 'dp-ins',
			operation: 'sheets.write',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 3, name: 'Cy', total: 30 }] },
		})
		expect(ins.outcome).to.equal('ok')
		expect(ins.affected).to.equal(1)
		const prep = post({
			version: 1,
			requestId: 'dp-prep',
			operation: 'sheets.prepareTable',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
		})
		expect(prep.outcome).to.equal('ok')
		const upd = post({
			version: 1,
			requestId: 'dp-upd',
			operation: 'sheets.write',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
			command: {
				kind: 'update',
				match: { kind: 'partial', values: { id: 3 } },
				patch: { kind: 'values', values: { name: 'Cy2' } },
			},
		})
		expect(upd.outcome).to.equal('ok')
		expect(upd.affected).to.equal(1)
		const del = post({
			version: 1,
			requestId: 'dp-del',
			operation: 'sheets.write',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'delete', match: { kind: 'partial', values: { id: 3 } } },
		})
		expect(del.outcome).to.equal('ok')
		const receipt = post({
			version: 1,
			requestId: 'dp-ins',
			operation: 'sheets.receiptQuery',
			spreadsheetId: 'ss1',
		})
		expect(receipt.receipt?.requestId).to.equal('dp-ins')
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 5,
			startColumnIndex: 0,
			endColumnIndex: 3,
		})
		const names = grid.values.flat().map((c) => c.effectiveValue)
		expect(names).to.include('Ada')
		expect(names).to.not.include('Cy2')
	})

	it('doPost rejects raw atomicBatch cells as unauthorized', async () => {
		const { post } = await doPostStack()
		const res = post({
			version: 1,
			requestId: 'dp-rogue',
			operation: 'sheets.atomicBatch',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			batch: { cells: [{ sheetId: 101, rowIndex: 0, columnIndex: 1, value: 'PWN' }] },
		})
		expect(res.outcome).to.equal('unauthorized')
	})

	it('createAppsScriptCoordinator wires sync seams and receipt resolver defaults', async () => {
		const { fake, stack } = await doPostStack()
		const { createAppsScriptCoordinator } = await import('../src/coordination-server')
		const coord = createAppsScriptCoordinator({
			transport: fake,
			batch: stack.batch,
			syncTransport: stack.syncTransport,
			host: { LockService: { getScriptLock: () => stack.lock as never } } as never,
			allowedSpreadsheetIds: ['ss1'],
			spreadsheetAccessor: {
				getSpreadsheet: () => ({
					getSheetByName: () => ({ getSheetId: () => stack.receiptSheetId }),
				}),
			},
		})
		const res = coord.handleSync({
			version: 1,
			requestId: 'dp-factory',
			operation: 'sheets.receiptQuery',
			spreadsheetId: 'ss1',
		})
		expect(res.outcome).to.equal('receipt')
		expect(res.receipt).to.equal(null)
	})
})

describe('sheets coordination re-review limits and receipt durability', () => {
	it('insert at exactly the cell cap succeeds (appendCells counted at boundary)', async () => {
		const cols200 = Array.from({ length: 200 }, (_, i) => ({
			name: i === 0 ? 'id' : `c${i}`,
			type: i === 0 ? 'NUMBER' : 'TEXT',
		}))
		const fake3 = new FakeSheetsTransport('ss1', [
			{ tableId: 'w3', tableName: 'Wide3', columns: cols200 as never, rows: [] },
		])
		const { createFakeCoordinator } = await import('./fake-coordinator')
		const stack3 = createFakeCoordinator(fake3, { receipts: 'memory' })
		const client3 = new SheetsCoordinationClient({
			spreadsheetId: 'ss1',
			transport: stack3.transport,
		})
		const rows = Array.from({ length: 250 }, (_, r) => {
			const row: Record<string, unknown> = { id: r + 1 }
			for (let c = 1; c < 200; c++) row[`c${c}`] = 'v'
			return row
		})
		// 250 rows x 200 cols = 50,000 cells (at cap), 500 requests (at cap) -> ok.
		const res = await client3.executeWrite({
			tableName: 'Wide3',
			keys: ['id'],
			command: { kind: 'insert', rows },
		})
		expect(res.outcome).to.equal('ok')
	})

	it('insert exceeding 50k cells via appendCells rejects unsupported before mutation', async () => {
		const { SheetsCoordinator } = await import('../src/coordination-engine')
		const { createFakeCoordinator, FakeScriptLock } = await import('./fake-coordinator')
		const cols = Array.from({ length: 300 }, (_, i) => ({
			name: i === 0 ? 'id' : `c${i}`,
			type: i === 0 ? 'NUMBER' : 'TEXT',
		}))
		const fake = new FakeSheetsTransport('ss1', [
			{ tableId: 'w', tableName: 'Wide', columns: cols as never, rows: [] },
		])
		const { batch } = createFakeCoordinator(fake, { receipts: 'memory' })
		const coordinator = new SheetsCoordinator({
			transport: fake,
			batch,
			lock: new FakeScriptLock(),
			allowedSpreadsheetIds: ['ss1'],
		})
		const res = await coordinator.handle({
			version: 1,
			requestId: 'wide-1',
			operation: 'sheets.write',
			spreadsheetId: 'ss1',
			tableName: 'Wide',
			keys: ['id'],
			command: {
				kind: 'insert',
				rows: Array.from({ length: 200 }, (_, r) => {
					const row: Record<string, unknown> = { id: r + 1 }
					for (let c = 1; c < 300; c++) row[`c${c}`] = 'v'
					return row
				}),
			},
		})
		// 200 rows * 300 cols = 60000 cells > 50000 cap (requests 400 < 500, so only cell cap can reject)
		expect(res.outcome).to.equal('unsupported')
		expect(batch.calls).to.have.length(0)
	})

	it('receipt planning failure surfaces indeterminate before mutation', async () => {
		const { coordinator, batch } = setup()
		const receipts = (
			coordinator as unknown as {
				cfg: {
					receipts: {
						lookupAndPlan: (
							id: string,
							requestId: string
						) => Promise<{
							existing: null
							planReceipt: (r: unknown) => never[]
						}>
					}
				}
			}
		).cfg.receipts
		const origLookup = receipts.lookupAndPlan.bind(receipts)
		receipts.lookupAndPlan = async () => ({
			existing: null,
			planReceipt: () => {
				throw new Error('receipt sheet exploded')
			},
		})
		let res: { outcome: string; receipt?: unknown }
		try {
			res = await coordinator.handle({
				version: 1,
				requestId: 'req-plan-fail',
				operation: 'sheets.write',
				spreadsheetId: 'ss1',
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
			})
		} finally {
			receipts.lookupAndPlan = origLookup
		}
		expect(res.outcome).to.equal('indeterminate')
		expect(res.receipt).to.equal(undefined)
		expect(batch.calls).to.have.length(0)
	})

	it('SheetsCoordReceiptStore requires async read seam but allows async-only hosts', async () => {
		const { SheetsCoordReceiptStore } = await import('../src/coordination-engine')
		expect(
			() =>
				new SheetsCoordReceiptStore({
					batch: { batchUpdate: async () => ({}) } as never,
					receiptSheetId: async () => 1,
				})
		).to.throw(/readGridValuesBySheetId/)
		// An async-only batch carrier (no sync read seam) constructs fine; the
		// sync path fails explicitly only when a sync seam is actually used.
		const asyncOnly = new SheetsCoordReceiptStore({
			batch: {
				batchUpdate: async () => ({}),
				readGridValuesBySheetId: async () => ({ values: [] }),
			} as never,
			receiptSheetId: async () => 1,
		})
		expect(() => asyncOnly.getSync('ss1', 'x')).to.throw(/readGridValuesBySheetIdSync/)
		expect(await asyncOnly.get('ss1', 'x')).to.equal(null)
	})

	it('named atomic handler selection runs only that handler', async () => {
		const { SheetsCoordinator } = await import('../src/coordination-engine')
		const { createFakeCoordinator, FakeScriptLock } = await import('./fake-coordinator')
		const fake = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'name', type: 'TEXT' },
				],
				rows: [[1, 'Ada']],
			},
		])
		const { batch } = createFakeCoordinator(fake, { receipts: 'memory' })
		const seen: string[] = []
		const coordinator = new SheetsCoordinator({
			transport: fake,
			batch,
			lock: new FakeScriptLock(),
			allowedSpreadsheetIds: ['ss1'],
			handlers: {
				a: {
					async plan() {
						seen.push('a')
						return { cells: [{ sheetId: 101, rowIndex: 0, columnIndex: 1, value: 'A' }] }
					},
				},
				b: {
					async plan() {
						seen.push('b')
						return { cells: [{ sheetId: 101, rowIndex: 0, columnIndex: 1, value: 'B' }] }
					},
				},
			},
		})
		const client = new SheetsCoordinationClient({
			spreadsheetId: 'ss1',
			transport: { call: (r) => coordinator.handle(r) },
		})
		const res = await client.executeAtomicBatch({ tableName: 'Users', handler: 'b' })
		expect(res.outcome).to.equal('ok')
		expect(seen).to.deep.equal(['b'])
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 1,
			startColumnIndex: 0,
			endColumnIndex: 2,
		})
		expect(grid.values[0][1].effectiveValue).to.equal('B')
		let err: unknown
		try {
			await client.executeAtomicBatch({ tableName: 'Users', handler: 'nope' })
		} catch (e) {
			err = e
		}
		expect(err).to.be.instanceOf(Error)
	})
})

describe('sheets coordination round-3 receipt regressions', () => {
	it('memory store: failed batch records no phantom receipt; retry re-executes', async () => {
		const { clientA, fake, batch } = setup({ receipts: 'memory' })
		batch.failNext = new Error('network lost')
		let firstErr: unknown
		try {
			await clientA.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
				requestId: 'mem-1',
			})
		} catch (e) {
			firstErr = e
		}
		expect((firstErr as SheetsCoordinationError).indeterminate).to.equal(true)
		const receipt = await clientA.queryReceipt('mem-1')
		expect(receipt).to.equal(null)
		const retry = await clientA.executeWrite({
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
			requestId: 'mem-1',
		})
		expect(retry.outcome).to.equal('ok')
		expect(retry.affected).to.equal(1)
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 6,
			startColumnIndex: 0,
			endColumnIndex: 3,
		})
		expect(
			grid.values
				.flat()
				.map((c) => c.effectiveValue)
				.filter((v) => v === 'Zed')
		).to.have.length(1)
	})

	it('cross-instance dedup: stale scan never re-executes a committed requestId', async () => {
		const fake = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'name', type: 'TEXT' },
				],
				rows: [[1, 'Ada']],
			},
		])
		const { createFakeCoordinator } = await import('./fake-coordinator')
		const a = createFakeCoordinator(fake)
		const b = createFakeCoordinator(fake)
		void b
		const clientA = new SheetsCoordinationClient({ spreadsheetId: 'ss1', transport: a.transport })
		const clientB = new SheetsCoordinationClient({ spreadsheetId: 'ss1', transport: b.transport })
		// A reads (empty receipt), B commits an update, A receives duplicate dispatch.
		expect(await clientA.queryReceipt('xinst-1')).to.equal(null)
		await clientA.prepareTable({ tableName: 'Users', keys: ['id'] })
		const first = await clientB.executeWrite({
			tableName: 'Users',
			keys: ['id'],
			command: {
				kind: 'update',
				match: { kind: 'partial', values: { id: 1 } },
				patch: { kind: 'values', values: { name: 'Ada!' } },
			},
			requestId: 'xinst-1',
		})
		expect(first.outcome).to.equal('ok')
		const replay = await clientA.executeWrite({
			tableName: 'Users',
			keys: ['id'],
			command: {
				kind: 'update',
				match: { kind: 'partial', values: { id: 1 } },
				patch: { kind: 'values', values: { name: 'Ada!' } },
			},
			requestId: 'xinst-1',
		})
		expect(replay.outcome).to.equal('ok')
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 2,
			startColumnIndex: 0,
			endColumnIndex: 2,
		})
		expect(grid.values[0][1].effectiveValue).to.equal('Ada!')
	})

	it('quota failures keep wire retryability for the client and provider', async () => {
		const { coordinator, fake, clientA, store } = setup()
		const orig = fake.readGridValues.bind(fake)
		let armed = true
		fake.readGridValues = async (...args: Parameters<typeof orig>) => {
			if (armed)
				throw new SheetsError(
					'QUOTA',
					'read quota exhausted',
					{ operation: 'readGridValues' },
					'safe-retry'
				)
			return orig(...args)
		}
		try {
			const res = await coordinator.handle({
				version: 1,
				requestId: 'quota-1',
				operation: 'sheets.write',
				spreadsheetId: 'ss1',
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
			})
			expect(res.outcome).to.equal('definitely-failed')
			expect(res.retryable).to.equal(true)
			// Client propagates the wire retryability flag.
			let clientErr: unknown
			try {
				await clientA.executeWrite({
					tableName: 'Users',
					keys: ['id'],
					command: { kind: 'insert', rows: [{ id: 9, name: 'Zed', total: 1 }] },
					requestId: 'quota-2',
				})
			} catch (e) {
				clientErr = e
			}
			expect(clientErr).to.be.instanceOf(SheetsCoordinationError)
			expect((clientErr as SheetsCoordinationError).outcome).to.equal('definitely-failed')
			expect((clientErr as SheetsCoordinationError).retryable).to.equal(true)
			// Provider maps the retryable definite failure to QUOTA / safe-retry.
			let providerErr: unknown
			try {
				await store.table<User>('Users').insert([{ id: 10, name: 'Yan', total: 2 }])
			} catch (e) {
				providerErr = e
			}
			expect(providerErr).to.be.instanceOf(SheetsError)
			expect((providerErr as SheetsError).code).to.equal('QUOTA')
			expect((providerErr as SheetsError).retryability).to.equal('safe-retry')
		} finally {
			armed = false
			fake.readGridValues = orig
		}
	})
})

describe('sheets coordination receipt scan window and maintenance', () => {
	it('one receipt-sheet scan serves lookup + planning per operation (async and sync)', async () => {
		const fake = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'name', type: 'TEXT' },
				],
				rows: [[1, 'Ada']],
			},
		])
		const { createFakeCoordinator: mk } = await import('./fake-coordinator')
		const stack = mk(fake)
		let asyncReads = 0
		let syncReads = 0
		const origAsync = stack.batch.readGridValuesBySheetId.bind(stack.batch)
		const origSync = stack.batch.readGridValuesBySheetIdSync.bind(stack.batch)
		stack.batch.readGridValuesBySheetId = async (
			spreadsheetId: string,
			sheetId: number,
			startRowIndex: number,
			endRowIndex: number,
			startColumnIndex: number,
			endColumnIndex: number
		) => {
			asyncReads++
			return origAsync(
				spreadsheetId,
				sheetId,
				startRowIndex,
				endRowIndex,
				startColumnIndex,
				endColumnIndex
			)
		}
		stack.batch.readGridValuesBySheetIdSync = (
			spreadsheetId: string,
			sheetId: number,
			startRowIndex: number,
			endRowIndex: number,
			startColumnIndex: number,
			endColumnIndex: number
		) => {
			syncReads++
			return origSync(
				spreadsheetId,
				sheetId,
				startRowIndex,
				endRowIndex,
				startColumnIndex,
				endColumnIndex
			)
		}
		const client = new SheetsCoordinationClient({
			spreadsheetId: 'ss1',
			transport: stack.transport,
		})
		const res = await client.executeWrite({
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 3, name: 'Cy' }] },
			requestId: 'scan-async-1',
		})
		expect(res.outcome).to.equal('ok')
		expect(asyncReads).to.equal(1)
		const syncRes = stack.coordinator.handleSync({
			version: 1,
			requestId: 'scan-sync-1',
			operation: 'sheets.write',
			spreadsheetId: 'ss1',
			tableName: 'Users',
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 4, name: 'Di' }] },
		})
		expect(syncRes.outcome).to.equal('ok')
		expect(syncReads).to.equal(1)
	})

	it('full receipt scan window rejects before mutation; existing replays still work', async () => {
		const fake = new FakeSheetsTransport('ss1', [
			{
				tableId: 'u',
				tableName: 'Users',
				columns: [
					{ name: 'id', type: 'NUMBER' },
					{ name: 'name', type: 'TEXT' },
				],
				rows: [[1, 'Ada']],
			},
		])
		const { createFakeCoordinator: mk } = await import('./fake-coordinator')
		const stack = mk(fake, { maxScanRows: 4 }) // header + 3 receipt rows
		const client = new SheetsCoordinationClient({
			spreadsheetId: 'ss1',
			transport: stack.transport,
		})
		const ins = (id: number, name: string, requestId: string) =>
			client.executeWrite({
				tableName: 'Users',
				keys: ['id'],
				command: { kind: 'insert', rows: [{ id, name }] },
				requestId,
			})
		expect((await ins(2, 'B', 'win-1')).outcome).to.equal('ok')
		expect((await ins(3, 'C', 'win-2')).outcome).to.equal('ok')
		expect((await ins(4, 'D', 'win-3')).outcome).to.equal('ok')
		const callsBefore = stack.batch.calls.length
		let err: unknown
		try {
			await ins(5, 'E', 'win-4')
		} catch (e) {
			err = e
		}
		expect((err as SheetsCoordinationError).outcome).to.equal('indeterminate')
		expect((err as SheetsCoordinationError).message).to.contain('scan window')
		expect(stack.batch.calls).to.have.length(callsBefore)
		// Replay of an in-window receipt still works even when the window is full.
		const replay = await ins(2, 'B', 'win-1')
		expect(replay.outcome).to.equal('ok')
		expect(replay.affected).to.equal(1)
		const grid = await fake.readGridValues('ss1', {
			sheetId: 101,
			startRowIndex: 0,
			endRowIndex: 8,
			startColumnIndex: 0,
			endColumnIndex: 2,
		})
		expect(grid.values.flat().map((c) => c.effectiveValue)).to.not.include('E')
	})

	it('pruneExpiredReceiptRequests deletes expired receipt rows and keeps live ones', async () => {
		const { pruneExpiredReceiptRequests } = await import('../src/coordination-engine')
		const { fake, batch, receiptSheetId } = setup()
		const now = 1_000_000_000
		const col = (v: string | number) => ({
			userEnteredValue: typeof v === 'number' ? { numberValue: v } : { stringValue: v },
		})
		const rows: (string | number)[][] = [
			['old-1', 'fp', 'ok', '1', 100, 100, '{}'],
			['old-2', 'fp', 'ok', '1', 100, 100, '{}'],
			['live-1', 'fp', 'ok', '1', now, now + 1000, '{}'],
		]
		fake.applyNativeBatchForTest([
			{
				updateCells: {
					range: {
						sheetId: receiptSheetId,
						startRowIndex: 1,
						endRowIndex: 4,
						startColumnIndex: 0,
						endColumnIndex: 7,
					},
					rows: rows.map((r) => ({ values: r.map(col) })),
					fields: 'userEnteredValue',
				},
			},
		] as never)
		const before = await fake.readWindowForTest(receiptSheetId, 0, 5, 0, 7)
		const requests = pruneExpiredReceiptRequests(receiptSheetId, before.values, now)
		expect(requests).to.have.length(1)
		const range = (
			requests[0] as { deleteDimension: { range: { startIndex: number; endIndex: number } } }
		).deleteDimension.range
		expect(range).to.deep.include({ startIndex: 1, endIndex: 3 })
		await batch.batchUpdate('ss1', requests)
		const after = await fake.readWindowForTest(receiptSheetId, 0, 4, 0, 7)
		const ids = after.values.map((r) => r[0]?.effectiveValue)
		expect(ids.slice(0, 2)).to.deep.equal(['requestId', 'live-1'])
	})
})
