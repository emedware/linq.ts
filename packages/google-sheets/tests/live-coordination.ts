// Live coordination scenarios (add-sheets-write-coordination task 3.2):
// two concurrent application callers through a DEPLOYED script endpoint.
// Guarded exactly like the base live suite: runs only under the explicit
// opt-in runner (LINQ_SHEETS_LIVE=1 + designated spreadsheet); ordinary
// collection reports a skip and makes zero Google requests. When the
// coordination endpoint URL is not configured, the scenario reports an
// explicit skip (not a pass) so missing deployment is visible.

import type { LiveIsolatedIds, LiveScenarioCtx, LiveScenarioDef } from './live-scenarios'
import { liveScheduler } from './live-scenarios'

export const LIVE_COORDINATION_ENDPOINT_ENV = 'LINQ_SHEETS_COORDINATION_URL'

function coordinationEndpoint(): string | null {
	const url = (process.env[LIVE_COORDINATION_ENDPOINT_ENV] ?? '').trim()
	return url ? url : null
}

async function runConcurrentCallers(ctx: LiveScenarioCtx, ids: LiveIsolatedIds): Promise<void> {
	const endpoint = coordinationEndpoint()
	if (!endpoint) {
		// Explicit skip (not a pass): no deployed endpoint configured.
		// biome-ignore lint/suspicious/noConsole: live contract -- stdout progress.
		console.log(
			`[live:coordinated-concurrent-callers] SKIPPED (actual skip): ${LIVE_COORDINATION_ENDPOINT_ENV} is not set; no deployed Apps Script endpoint to exercise for spreadsheet ${ctx.spreadsheetId}`
		)
		return
	}
	const { SheetsCoordinationClient } = await import('../src/coordination')
	const transport = {
		async call(request: unknown) {
			const res = await fetch(endpoint, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(request),
			})
			if (!res.ok) throw new Error(`coordination endpoint HTTP ${res.status}`)
			return res.json()
		},
	}
	const callerA = new SheetsCoordinationClient({
		spreadsheetId: ctx.spreadsheetId,
		transport,
		sessionLabel: 'live-a',
		scheduler: liveScheduler(),
	})
	const callerB = new SheetsCoordinationClient({
		spreadsheetId: ctx.spreadsheetId,
		transport,
		sessionLabel: 'live-b',
		scheduler: liveScheduler(),
	})
	const [a, b] = await Promise.allSettled([
		callerA.executeWrite({
			tableName: ids.tableName,
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 9101, name: 'LiveA', total: '1' }] },
		}),
		callerB.executeWrite({
			tableName: ids.tableName,
			keys: ['id'],
			command: { kind: 'insert', rows: [{ id: 9102, name: 'LiveB', total: '2' }] },
		}),
	])
	const oks = [a, b].filter((r) => r.status === 'fulfilled')
	if (oks.length < 1)
		throw new Error(
			'both concurrent coordinated callers failed; expected at least one serialized success'
		)
	const rejected = [a, b].find((r) => r.status === 'rejected')
	if (rejected && rejected.status === 'rejected') {
		const outcome = (rejected.reason as { outcome?: string })?.outcome
		if (outcome !== 'busy') throw rejected.reason
	}
	// Native batch failure must apply nothing: a client atomicBatch with
	// raw cells is unauthorized by design, so instead verify the seeded
	// cell is untouched after a rejected unauthorized attempt.
	let batchErr: unknown = null
	try {
		await (
			callerA as unknown as { executeAtomicBatch(i: unknown): Promise<unknown> }
		).executeAtomicBatch({
			tableName: ids.tableName,
			batch: {
				cells: [
					{ sheetId: ids.sheetId, rowIndex: 1, columnIndex: 1, value: 'Hacked' },
					{ sheetId: ids.sheetId, rowIndex: 999999, columnIndex: 99, value: 'x' },
				],
			},
		})
	} catch (e) {
		batchErr = e
	}
	if (!batchErr) throw new Error('unauthorized raw atomicBatch unexpectedly succeeded')
	const raw = await ctx.raw.getValues(ctx.spreadsheetId, `${ids.worksheetTitle}!A1:C4`)
	const flat = JSON.stringify(raw.values ?? [])
	if (flat.includes('Hacked')) throw new Error('invalid native batch mutated a business cell')
}

export const LIVE_COORDINATION_SCENARIOS: LiveScenarioDef[] = [
	{
		stage: 'coordinated-concurrent-callers',
		contract:
			'two concurrent application callers serialize through the deployed script endpoint; invalid native batch applies nothing',
		worksheet: 'coordination',
		run: runConcurrentCallers,
	},
]
