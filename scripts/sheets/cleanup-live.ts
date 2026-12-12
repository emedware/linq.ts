import { acquireLiveTokenSupplier } from '../../packages/google-sheets/tests/live-auth'
import { createRawClient } from '../../packages/google-sheets/tests/live-raw'
import {
	LIVE_MARKER_KEY,
	selectExpiredOwnedWorksheets,
} from '../../packages/google-sheets/tests/live-resources'
import { liveFailureSummary, resolveLiveConfig } from '../../packages/google-sheets/tests/setup'

try {
	const { spreadsheetId } = resolveLiveConfig(process.env)
	const raw = createRawClient(await acquireLiveTokenSupplier())
	const meta = await raw.getSpreadsheet(spreadsheetId)
	const sheets = (meta.sheets ?? []).flatMap((sheet) => {
		const { sheetId, title } = sheet.properties ?? {}
		if (typeof sheetId !== 'number' || typeof title !== 'string') return []
		const markers = (sheet.developerMetadata ?? []).filter((m) => m.metadataKey === LIVE_MARKER_KEY)
		return [
			{ sheetId, title, markerNote: markers.length === 1 ? markers[0].metadataValue : undefined },
		]
	})
	const expired = selectExpiredOwnedWorksheets(sheets)
	const dry = process.argv.includes('--dry-run')
	if (!dry && expired.length > 0) {
		await raw.batchUpdate(
			spreadsheetId,
			expired.map(({ sheetId }) => ({ deleteSheet: { sheetId } }))
		)
	}
	// biome-ignore lint/suspicious/noConsole: cleanup CLI -- stdout summary.
	console.log(
		`sheets-cleanup: ${dry ? 'would delete' : 'deleted'} ${expired.length} expired owned worksheet(s)`
	)
} catch (error) {
	// biome-ignore lint/suspicious/noConsole: cleanup CLI -- stderr failure.
	console.error(liveFailureSummary('cleanup', error))
	process.exitCode = 1
}
