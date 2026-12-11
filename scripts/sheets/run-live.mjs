// Explicit Sheets live contract runner: preflight, then a narrowly selected
// mocha run with the opt-in flag set. Ordinary `pnpm test` collection never
// enables live scenarios: live.contract.test.ts registers a passing skip
// unless LINQ_SHEETS_LIVE=1, and only the live path dynamically imports the
// test-only ADC auth helper.
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const preflight = spawnSync(process.execPath, [join(root, 'scripts/sheets/check-live-preflight.mjs')], {
	env: process.env,
	stdio: 'inherit',
})
if (preflight.status !== 0) process.exit(preflight.status ?? 2)

const res = spawnSync(
	'pnpm',
	[
		'--filter',
		'@linq.ts/google-sheets',
		'exec',
		'mocha',
		'--no-config',
		'--require',
		'tsx',
		'--node-option',
		'import=tsx',
		'--node-option',
		'env-file-if-exists=.env',
		'--node-option',
		'env-file-if-exists=../../.env',
		'tests/live.contract.test.ts',
		'--reporter',
		'spec',
		'--grep',
		'sheets live contract',
	],
	{
		cwd: root,
		stdio: 'inherit',
		env: { ...process.env, LINQ_SHEETS_LIVE: '1' },
	}
)
process.exit(res.status ?? 1)
