// Preflight for the explicit Sheets live contract suite.
// Fails nonzero with actionable guidance before any mutation when the
// explicit opt-in flag or the disposable spreadsheet is missing.
const LIVE_FLAG = 'LINQ_SHEETS_LIVE'
const SPREADSHEET_VAR = 'GOOGLE_SHEETS_TEST_SPREADSHEET_ID'

const flag = (process.env[LIVE_FLAG] ?? '').trim()
const spreadsheet = (process.env[SPREADSHEET_VAR] ?? '').trim()

if (flag !== '1') {
	console.error(
		`sheets-live: not opted in. Set ${LIVE_FLAG}=1 and ${SPREADSHEET_VAR}=<disposable-spreadsheet-id>. ` +
			`Ordinary tests skip live coverage without Google requests. Run: pnpm test:sheets:live`
	)
	process.exit(2)
}
if (!spreadsheet) {
	console.error(
		`sheets-live: missing ${SPREADSHEET_VAR}. Designate the disposable test spreadsheet shared ` +
			`with the test service account (editor). See packages/google-sheets/README.md "Live contract tests".`
	)
	process.exit(2)
}
console.log(`sheets-live: preflight ok (spreadsheet ${spreadsheet.slice(0, 8)}…; token via ADC/WIF at runtime)`)
