// Fence: the test-only live auth helper (google-auth-library) must never be
// statically imported by ordinary test files or shipped source — only the
// explicit live entry points may dynamically import it. Ordinary tests must
// also never import google-auth-library directly.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const pkgDir = join(root, 'packages/google-sheets')
const offenders = []

// 1. No static import of ./auth or ./live-auth outside the explicit live suite.
const testFiles = readdirSync(join(pkgDir, 'tests')).filter((f) => f.endsWith('.test.ts'))
for (const file of testFiles) {
	const src = readFileSync(join(pkgDir, 'tests', file), 'utf8')
	if (file.startsWith('live.') || file === 'live.contract.test.ts') continue
	if (/\bfrom\s+['\"]\.\/(live-auth|auth)['\"]/.test(src) || /\bimport\s*\(\s*['\"]google-auth-library['\"]/.test(src)) {
		offenders.push(`tests/${file}: must not import test-only live auth (dynamic import in the live suite only)`)
	}
	if (/\bfrom\s+['\"]google-auth-library['\"]/.test(src)) {
		offenders.push(`tests/${file}: must not statically import google-auth-library`)
	}
}

// 2. Shipped source stays credential-free.
const srcFiles = readdirSync(join(pkgDir, 'src')).filter((f) => f.endsWith('.ts'))
for (const file of srcFiles) {
	const src = readFileSync(join(pkgDir, 'src', file), 'utf8')
	if (file === 'auth-browser.ts') continue
	if (/google-auth-library|GOOGLE_APPLICATION_CREDENTIALS|getAccessToken/.test(src)) {
		offenders.push(`src/${file}: shipped source must stay credential-free`)
	}
}

if (offenders.length > 0) {
	console.error('sheets live-auth fence violations:\n' + offenders.map((o) => ` - ${o}`).join('\n'))
	process.exit(1)
}
console.log('sheets live-auth fence ok: test-only auth stays in the explicit live path')
