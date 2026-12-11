// Deterministic coverage for per-run isolation + exact-ID teardown + 24h
// age-qualified cleanup selection (tasks 2.1-2.3). No Google access.
import { expect } from 'chai'
import {
	buildRunSetupRequests,
	buildRunTeardownRequests,
	isOwnedWorksheet,
	LIVE_CLEANUP_AFTER_MS,
	type LiveSheetsSurface,
	newRunId,
	runMarkerValue,
	runWorksheetTitle,
	selectExpiredOwnedWorksheets,
	teardownReport,
	waitForTablesReady,
	withDeadline,
} from './live-resources'

describe('sheets live resources (no Google access)', () => {
	it('per-run IDs isolate duplicate runs; no broad resets', () => {
		const a = newRunId(1000, 'aaaa')
		const b = newRunId(1000, 'bbbb')
		expect(a).to.not.equal(b)
		const req = buildRunSetupRequests(runWorksheetTitle(a), [
			{ tableName: 'Users', columns: [{ columnName: 'id', columnType: 'NUMBER' }], rowCount: 2 },
		])
		expect(req).to.have.length(2)
		const add = (req[0] as { addSheet: { properties: { title: string } } }).addSheet
		expect(add.properties.title).to.equal(runWorksheetTitle(a))
		const tab = (req[1] as { addTable: { table: { name: string } } }).addTable
		expect(tab.table.name).to.equal('Users')
		// Teardown addresses the exact sheet ID only.
		expect(buildRunTeardownRequests(123)).to.deep.equal([{ deleteSheet: { sheetId: 123 } }])
	})

	it('ownership requires exact prefix + well-formed marker', () => {
		const ok = isOwnedWorksheet('linq-live-x', runMarkerValue('x', 1000))
		expect(ok?.runId).to.equal('x')
		expect(isOwnedWorksheet('Other-x', runMarkerValue('x', 1000))).to.equal(null)
		expect(isOwnedWorksheet('linq-live-x', null)).to.equal(null)
		expect(isOwnedWorksheet('linq-live-x', 'garbage')).to.equal(null)
	})

	it('cleanup selects only expired owned worksheets', () => {
		const now = 10 * LIVE_CLEANUP_AFTER_MS
		const old = now - LIVE_CLEANUP_AFTER_MS - 1
		const fresh = now - 1000
		const sheets = [
			{ sheetId: 1, title: 'linq-live-old', markerNote: runMarkerValue('old', old) },
			{ sheetId: 2, title: 'linq-live-fresh', markerNote: runMarkerValue('fresh', fresh) },
			{ sheetId: 3, title: 'Users', markerNote: runMarkerValue('x', old) },
			{ sheetId: 4, title: 'linq-live-bad', markerNote: 'malformed' },
			{ sheetId: 5, title: 'linq-live-none', markerNote: null },
		]
		const sel = selectExpiredOwnedWorksheets(sheets, now)
		expect(sel.map((s) => s.sheetId)).to.deep.equal([1])
	})

	it('bounded readiness polling terminates with stage context', async () => {
		let calls = 0
		const surface: LiveSheetsSurface = {
			async batchUpdate() {
				return {}
			},
			async spreadsheetsGet() {
				calls++
				return calls >= 2 ? { sheets: [{ tables: [{ name: 'Users' }] }] } : { sheets: [] }
			},
		}
		await waitForTablesReady(surface, 'ss', ['Users'], { timeoutMs: 5000, pollMs: 5 })
		const never: LiveSheetsSurface = {
			async batchUpdate() {
				return {}
			},
			async spreadsheetsGet() {
				return { sheets: [] }
			},
		}
		try {
			await waitForTablesReady(never, 'ss', ['Users'], { timeoutMs: 30, pollMs: 5 })
			expect.fail('expected setup deadline')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('setup: table metadata not visible')
		}
	})

	it('teardown deadlines + dual-failure reports preserve both errors', async () => {
		try {
			await withDeadline('teardown', 20, () => new Promise((r) => setTimeout(() => r(1), 5000)))
			expect.fail('expected deadline')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('exceeded deadline')
		}
		const both = teardownReport('r1', new Error('scenario boom'), new Error('cleanup boom'))
		expect(both).to.contain('scenario FAILED')
		expect(both).to.contain('teardown FAILED')
		expect(teardownReport('r1', null, null)).to.contain('teardown ok')
	})

	it('partial setup still yields exact teardown identity', () => {
		// Setup created the worksheet but table creation failed: the teardown
		// identity is the worksheet title/sheetId, never a broad clear.
		const runId = newRunId(42, 'zz')
		const title = runWorksheetTitle(runId)
		expect(title.startsWith('linq-live-')).to.equal(true)
		const teardown = buildRunTeardownRequests(777)
		expect(JSON.stringify(teardown)).to.not.contain('clear')
		expect(teardown).to.deep.equal([{ deleteSheet: { sheetId: 777 } }])
	})
})
