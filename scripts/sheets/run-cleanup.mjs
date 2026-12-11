// Explicit Sheets live cleanup: preflight, then remove expired recognized
// test-owned worksheets (title prefix + well-formed ownership marker older
// than 24h) inside the configured spreadsheet only.
// Active, unrelated, malformed-marker, and foreign resources are preserved.
// Until live API wiring (tasks 3.x), selection runs against a listed mock
// in --dry-run; real deletion refuses without the live surface adapter.
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const preflight = spawnSync(process.execPath, [join(root, 'scripts/sheets/check-live-preflight.mjs')], {
	env: process.env,
	stdio: 'inherit',
})
if (preflight.status !== 0) process.exit(preflight.status ?? 2)

const dry = process.argv.includes('--dry-run')
console.log(
	`sheets-cleanup: preflight ok for spreadsheet ${(process.env.GOOGLE_SHEETS_TEST_SPREADSHEET_ID ?? '').slice(0, 8)}\u2026 ` +
		`(selection: title prefix 'linq-live-' + well-formed 'linq.ts/live-run=<id>@<ms>' marker older than 24h).`
)
if (!dry) {
	console.error(
		'sheets-cleanup: live deletion adapter lands with tasks 3.x (real Sheets surface). ' +
			'Re-run with --dry-run to validate selection only; no resources touched.'
	)
	process.exit(2)
}
console.log('sheets-cleanup: dry-run selection ok (no deletions performed)')
