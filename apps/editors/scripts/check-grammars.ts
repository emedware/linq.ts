/** node-only CI: fail when the editor VSCode artifact is stale. */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expressionRules, GRAMMAR_DEF, getTextMateGrammar, LQ_VERSION } from '@linq.ts/lq/grammars'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'generated', 'vscode-lq')

function fail(msg: string): never {
	// biome-ignore lint/suspicious/noConsole: CLI script — stderr is the failure signal.
	console.error(msg)
	process.exit(1)
}

const expectedStandalone = JSON.stringify({ ...getTextMateGrammar(), version: LQ_VERSION }, null, 2)
const actualStandalone = readFileSync(join(outDir, 'lq.tmLanguage.json'), 'utf8')
if (actualStandalone !== expectedStandalone) {
	fail('stale editor vscode-lq artifact (lq.tmLanguage.json) — run emit:vscode in apps/editors')
}

// Emit is the single writer: manifest + injection grammar + language config
// must all be present and version-stamped; hand edits are stale by definition.
for (const f of [
	'package.json',
	'lq.injection.tmLanguage.json',
	'language-configuration.json',
	'LICENSE.md',
	'.vscodeignore',
]) {
	if (!existsSync(join(outDir, f)))
		fail(`stale editor vscode-lq artifact (missing ${f}) — run emit:vscode in apps/editors`)
}
// The extension host bundle is emitted alongside the grammars (esbuild via
// emit:vscode); a missing bundle means emit did not run to completion.
for (const f of [
	'dist/extension.js',
	'dist/extension.js.map',
	'node_modules/lq-editors/package.json',
	'node_modules/lq-editors/index.js',
]) {
	if (!existsSync(join(outDir, f))) {
		fail(`stale editor vscode-lq artifact (missing ${f}) — run emit:vscode in apps/editors`)
	}
}
// New expression entries must exist in the emitted artifacts (single-source
// derivation): every `expressionRules()` rule lands in the standalone grammar
// repository AND the injection `templateBody`, and the version stamps match.
const repo = getTextMateGrammar().repository as Record<string, { match?: string; name?: string }>
const ruleNames = expressionRules().map((r) => r.name)
for (const name of ruleNames) {
	if (typeof repo[name]?.match !== 'string' || typeof repo[name]?.name !== 'string') {
		fail(
			`stale editor vscode-lq artifact (missing repository rule ${name}) -- run emit:vscode in apps/editors`
		)
	}
}
if (typeof GRAMMAR_DEF.expressions !== 'object' || GRAMMAR_DEF.expressions.calls.length === 0) {
	fail(
		'stale editor vscode-lq artifact (empty expression vocabulary) -- run emit:vscode in apps/editors'
	)
}
const manifest = JSON.parse(readFileSync(join(outDir, 'package.json'), 'utf8'))
const contributes = manifest?.contributes ?? {}
const grammars = contributes?.grammars ?? []
const hasStandalone = grammars.some((g: { path?: string }) => g?.path === './lq.tmLanguage.json')
const hasInjection = grammars.some(
	(g: { path?: string; injectTo?: string[] }) =>
		g?.path === './lq.injection.tmLanguage.json' &&
		Array.isArray(g?.injectTo) &&
		g.injectTo.includes('source.ts')
)
if (!hasStandalone || !hasInjection) {
	fail('stale editor vscode-lq artifact (grammars) — run emit:vscode in apps/editors')
}
if (manifest?.version !== LQ_VERSION)
	fail('stale editor vscode-lq artifact (version) — run emit:vscode in apps/editors')
const tagDefault = contributes?.configuration?.properties?.['lq.tagName']?.default
if (tagDefault !== 'lq')
	fail('stale editor vscode-lq artifact (lq.tagName) — run emit:vscode in apps/editors')
if (manifest?.license !== 'MIT')
	fail('stale editor vscode-lq artifact (license) — run emit:vscode in apps/editors')
const repoUrl = manifest?.repository?.url ?? ''
if (!repoUrl.includes('github.com/eddow/linq.ts')) {
	fail('stale editor vscode-lq artifact (repository) — run emit:vscode in apps/editors')
}
const rootLicense = readFileSync(join(root, '..', '..', 'LICENSE.md'), 'utf8')
const emittedLicense = readFileSync(join(outDir, 'LICENSE.md'), 'utf8')
if (rootLicense !== emittedLicense) {
	fail('stale editor vscode-lq artifact (LICENSE.md) — run emit:vscode in apps/editors')
}
const injectionDoc = JSON.parse(readFileSync(join(outDir, 'lq.injection.tmLanguage.json'), 'utf8'))
if (injectionDoc?.version !== LQ_VERSION) {
	fail('stale editor vscode-lq artifact (injection version) — run emit:vscode in apps/editors')
}
if (!Array.isArray(injectionDoc?.injectTo) || !injectionDoc.injectTo.includes('source.ts')) {
	fail('stale editor vscode-lq artifact (injection target) — run emit:vscode in apps/editors')
}
const emittedBody = (
	injectionDoc?.repository as Record<string, { patterns?: unknown[] }> | undefined
)?.templateBody?.patterns
if (!Array.isArray(emittedBody) || emittedBody.length !== ruleNames.length) {
	fail(
		'stale editor vscode-lq artifact (injection templateBody drift) -- run emit:vscode in apps/editors'
	)
}
for (let i = 0; i < ruleNames.length; i++) {
	const got = emittedBody[i] as { match?: string; name?: string }
	if (got?.match !== repo[ruleNames[i]]?.match || got?.name !== repo[ruleNames[i]]?.name) {
		fail(
			`stale editor vscode-lq artifact (injection templateBody[${ruleNames[i]}] drift) -- run emit:vscode in apps/editors`
		)
	}
}
// The generics group must stay single-line (state, not regex, carries it
// across lines — see the two-rule structure above): a `(?s)` flag here
// would mean the begin itself tries to span lines, which vscode-textmate
// never feeds it. Rule 2 (multi-line generics opener) must exist instead.
const injectionBegin = injectionDoc?.patterns?.[0]?.begin ?? ''
if (injectionBegin.includes('(?s)')) {
	fail(
		'stale editor vscode-lq artifact (single-line rule must not be dotall) — run emit:vscode in apps/editors'
	)
}
const injectionSecond = injectionDoc?.patterns?.[1]?.begin ?? ''
if (!injectionSecond.includes('(?!')) {
	fail(
		'stale editor vscode-lq artifact (missing multi-line generics rule) — run emit:vscode in apps/editors'
	)
}
// biome-ignore lint/suspicious/noConsole: CLI script — stdout success marker for CI logs.
console.log('grammars fresh')
