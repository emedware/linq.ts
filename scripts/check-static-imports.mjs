import { execSync } from 'node:child_process'
const dirs = [
	'packages/core/src',
	'packages/knex/src',
	'packages/lq/src',
	'packages/google-sheets/src',
	'apps/editors/src',
]
const raw = execSync('grep -rnE "import[[:space:]]*\\(" ' + dirs.join(' ') + ' || true', { encoding: 'utf8' })
const NL = String.fromCharCode(10)
// Type-position `import('...')` (erased at compile) passes; only
// expression-position dynamic imports fail the gate.
const hits = raw.split(NL).map((l) => l.trim()).filter((l) => l.length > 0 && !/\bimport\s*\(\s*'[^']*'\s*\)/.test(l))
if (hits.length > 0) {
  console.error('dynamic import() in shipped source:' + NL + hits.join(NL))
  process.exit(1)
}
console.log('no dynamic import() in shipped source')
