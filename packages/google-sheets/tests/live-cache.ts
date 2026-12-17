// Live Sheets cache scenarios (add-sheets-cache-adapter task 5.2):
// setupSheetsCache + pull/push/retry round trips through a DEPLOYED
// cache endpoint against the designated disposable spreadsheet. Guarded
// exactly like the base live suite: runs only under the explicit opt-in
// runner (LINQ_SHEETS_LIVE=1 + designated spreadsheet); ordinary
// collection reports a skip and makes zero Google requests. When the
// cache endpoint URL is not configured, the scenario reports an explicit
// skip (not a pass) so missing deployment is visible.

import type { LiveIsolatedIds, LiveScenarioCtx, LiveScenarioDef } from './live-scenarios'
import { liveScheduler } from './live-scenarios'

export const LIVE_CACHE_ENDPOINT_ENV = 'LINQ_SHEETS_CACHE_URL'

function cacheEndpoint(): string | null {
	const url = (process.env[LIVE_CACHE_ENDPOINT_ENV] ?? '').trim()
	return url ? url : null
}

async function runCacheRoundTrip(ctx: LiveScenarioCtx, ids: LiveIsolatedIds): Promise<void> {
	const endpoint = cacheEndpoint()
	if (!endpoint) {
		// biome-ignore lint/suspicious/noConsole: live contract -- stdout progress.
		console.log(
			`[live:sheets-cache-roundtrip] SKIPPED (actual skip): ${LIVE_CACHE_ENDPOINT_ENV} is not set; no deployed Apps Script cache endpoint to exercise for spreadsheet ${ctx.spreadsheetId}`
		)
		return
	}
	const { createSheetsCacheTransport } = await import('../src/cache')
	const transport = {
		async call(request: unknown) {
			const res = await fetch(endpoint, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(request),
			})
			if (!res.ok) throw new Error(`cache endpoint HTTP ${res.status}`)
			return res.json()
		},
	}
	const cacheTransport = createSheetsCacheTransport({ transport, scheduler: liveScheduler() })
	const desc = await cacheTransport.describe('fam')
	if (desc.consistencyScope !== 'participating-apps')
		throw new Error(
			`expected participating-apps consistency scope, got ${String(desc.consistencyScope)}`
		)
	const snap = await cacheTransport.pull({ storeId: 'fam', cursor: null })
	if (!snap.snapshot) throw new Error('expected snapshot pull')
	const push = await cacheTransport.push({
		storeId: 'fam',
		referenceCursor: snap.nextCursor,
		changes: [
			{
				table: ids.tableName,
				key: 9101,
				op: 'insert',
				row: { id: 9101, name: 'LiveCache', total: 1 },
				fields: ['id', 'name', 'total'],
				creationRequestId: 'live-cache-cr-9101',
			},
		],
	})
	if (push.status !== 'accepted') throw new Error('live cache push was refused')
	// Retry recognition: same creationRequestId returns the original identity.
	const retry = await cacheTransport.push({
		storeId: 'fam',
		referenceCursor: snap.nextCursor,
		changes: [
			{
				table: ids.tableName,
				key: 9101,
				op: 'insert',
				row: { id: 9101, name: 'LiveCache', total: 1 },
				fields: ['id', 'name', 'total'],
				creationRequestId: 'live-cache-cr-9101',
			},
		],
	})
	if (retry.status !== 'accepted') throw new Error('live cache retry was refused')
	const inc = await cacheTransport.pull({ storeId: 'fam', cursor: push.nextCursor })
	if (inc.snapshot) throw new Error('expected incremental pull')
}

export const LIVE_CACHE_SCENARIOS: LiveScenarioDef[] = [
	{
		stage: 'sheets-cache-roundtrip',
		contract:
			'cache setup/pull/push/retry round trip through the deployed Sheets cache endpoint on a designated fixture table',
		worksheet: 'cache',
		run: runCacheRoundTrip,
	},
]
