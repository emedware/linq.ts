// Explicit Sheets live cleanup: preflight, then remove expired recognized
// test-owned worksheets (title prefix + well-formed ownership marker older
// than 24h) inside the configured spreadsheet only.
// Active, unrelated, malformed-marker, and foreign resources are preserved.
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
const result = spawnSync(process.execPath, [
	'--import=tsx', join(root, 'scripts/sheets/cleanup-live.ts'),
	...(dry ? ['--dry-run'] : []),
], { cwd: root, env: process.env, stdio: 'inherit' })
process.exit(result.status ?? 1)
