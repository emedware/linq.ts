import { expect } from 'chai'
import { LIVE_CACHE_SCENARIOS } from './live-cache'
import { LIVE_COORDINATION_SCENARIOS } from './live-coordination'
import { newRunId } from './live-resources'
import { createLiveCtx, LIVE_SCENARIOS, setupLiveTable, teardownLiveSheet } from './live-scenarios'
import { liveFailureSummary } from './setup'

// Explicit opt-in live contract suite: ordinary runs (no LINQ_SHEETS_LIVE=1)
// report one honest skip with zero Google requests; explicit runs execute
// every scenario in live-scenarios.ts against isolated worksheets in the
// designated spreadsheet, with exact-ID teardown on success AND failure.
describe('sheets live contract (opt-in)', () => {
	const enabled = process.env.LINQ_SHEETS_LIVE === '1'

	if (!enabled) {
		it('skips without Google requests when not explicitly opted in', async () => {
			expect(process.env.LINQ_SHEETS_LIVE ?? '').to.not.equal('1')
		})
		return
	}

	const spreadsheetId = (process.env.GOOGLE_SHEETS_TEST_SPREADSHEET_ID ?? '').trim()
	if (!spreadsheetId)
		throw new Error(
			'live run without GOOGLE_SHEETS_TEST_SPREADSHEET_ID (preflight should have failed first)'
		)

	for (const scenario of [
		...LIVE_SCENARIOS,
		...LIVE_COORDINATION_SCENARIOS,
		...LIVE_CACHE_SCENARIOS,
	]) {
		it(`${scenario.stage} (live)`, async function () {
			this.timeout(300000)
			// Quota pacing: the Sheets per-user read quota (~60/min) is shared by
			// provider + raw observations; sleep between scenarios to stay under it.
			await new Promise((r) => setTimeout(r, 15000))
			const runId = newRunId()
			const tableName = `Live_${scenario.worksheet}_${runId}`
				.replace(/[^A-Za-z0-9_]/g, '')
				.slice(0, 80)
			const ctx = await createLiveCtx(spreadsheetId, runId, tableName)
			const seed: unknown[][] =
				scenario.stage === 'schema-types-blank-boundary'
					? [
							[1, 'Ada', '10'],
							[2, null, '20'],
						]
					: [
							[1, 'Ada', '10'],
							[2, 'Bob', '20'],
						]
			const { sheetId, worksheetTitle } = await setupLiveTable(ctx, tableName, seed)
			let scenarioError: unknown = null
			try {
				await scenario.run(ctx, {
					tableName,
					tableId: '',
					sheetId,
					worksheetTitle,
				})
			} catch (e) {
				scenarioError = e
			}
			let teardownError: unknown = null
			try {
				await teardownLiveSheet(ctx, sheetId)
			} catch (e) {
				teardownError = e
			}
			const requests = ctx.requests()
			if (scenarioError || teardownError) {
				const parts = [`run ${runId} sheet ${sheetId} requests=${requests}`]
				if (scenarioError)
					parts.push(`scenario FAILED: ${liveFailureSummary(scenario.stage, scenarioError)}`)
				if (teardownError)
					parts.push(
						`teardown FAILED: ${liveFailureSummary('teardown', teardownError)} (retry cleanup: pnpm test:sheets:cleanup)`
					)
				else parts.push('teardown ok')
				expect.fail(parts.join(' | '))
			}
			// biome-ignore lint/suspicious/noConsole: live contract -- stdout progress.
			console.log(
				`[live:${scenario.stage}] passed (live) run=${runId} sheet=${sheetId} requests=${requests}`
			)
		})
	}
})
