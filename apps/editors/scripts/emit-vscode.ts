/** node-only: write the version-stamped editor VSCode artifact from grammar-def. */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expressionRules, getTextMateGrammar, LQ_VERSION } from '@linq.ts/lq/grammars'

const DEFAULT_TAG = 'lq'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'generated', 'vscode-lq')
mkdirSync(outDir, { recursive: true })
// Backtick char without nesting a template literal inside one.
const BT = String.fromCharCode(96)
const grammar = getTextMateGrammar()
writeFileSync(
	join(outDir, 'lq.tmLanguage.json'),
	JSON.stringify({ ...grammar, version: LQ_VERSION }, null, 2)
)

// Injection grammar: colour `<defaultTag>` template bodies inside TS/TSX/JS.
// Dynamic tags are served by the semantic-tokens provider in src/extension.ts.
// Single-source: `templateBody` reads the ordered `expressionRules()` from
// `getTextMateGrammar()`'s repository -- no literal match lists live here.
const templateBody = expressionRules().map((r) => {
	const entry = grammar.repository[r.name] as { match?: string } | undefined
	return {
		match: entry?.match ?? r.match,
		name: (grammar.repository[r.name] as { name?: string })?.name ?? r.scope,
	}
})
const injection = {
	name: `lq injection (${DEFAULT_TAG})`,
	scopeName: 'inline.lq',
	injectionSelector:
		'L:source.ts -comment -string, L:source.tsx -comment -string, L:source.js -comment -string',
	injectTo: ['source.ts', 'source.tsx', 'source.js'],
	// vscode-textmate matches each `begin` against ONE line, so a single rule
	// can never pair `lq<{` (line N) with its backtick (line N+k). Two rules:
	//  1. the single-line case: `<tag>[<...>]` + backtick on the same line,
	//  2. the multi-line generics case: a `begin` on the tag line pushes a
	//     state that keeps eating generics lines until the backtick line,
	//     then pops into the template body via `endCaptures`-style nesting.
	repository: {
		templateBody: {
			patterns: templateBody,
		},
	},
	patterns: [
		{
			// Single-line open: `<tag>`, `<tag> `, or `<tag><...>` + backtick.
			begin: `(?x)\\b(${DEFAULT_TAG})((?:<[^${BT}\\n]*>)?)(\\s*${BT})`,
			beginCaptures: {
				'1': { name: 'entity.name.tag.lq' },
				'2': {
					patterns: [{ match: `\\b[A-Za-z_][A-Za-z0-9_.<>\\[\\],\\s]*`, name: 'storage.type.lq' }],
				},
				'3': { name: 'punctuation.definition.string.template.begin.lq' },
			},
			end: BT,
			endCaptures: { '0': { name: 'punctuation.definition.string.template.end.lq' } },
			name: 'meta.template.lq',
			patterns: [{ include: '#templateBody' }],
		},
		{
			// Multi-line generics open: `<tag><` with NO backtick on the tag
			// line. The rule stays on the stack across lines (state carries,
			// each regex stays single-line). A nested rule spots the backtick
			// line and opens the template body from there to the closing
			// backtick — so the body colours even when the tag line has none.
			begin: `\\b(${DEFAULT_TAG})(<)(?![^\\n]*${BT})`,
			beginCaptures: {
				'1': { name: 'entity.name.tag.lq' },
				'2': { name: 'punctuation.definition.typeparameters.begin.lq' },
			},
			end: `(?<=${BT})`,
			name: 'meta.typeparameters.lq',
			patterns: [
				{
					match: '[A-Za-z_][A-Za-z0-9_.<>\\[\\],\\s:;|&?{}()-]*',
					name: 'storage.type.lq',
				},
				{ match: '[<>]', name: 'punctuation.definition.typeparameters.lq' },
				{
					begin: BT,
					beginCaptures: {
						'0': { name: 'punctuation.definition.string.template.begin.lq' },
					},
					end: BT,
					endCaptures: {
						'0': { name: 'punctuation.definition.string.template.end.lq' },
					},
					name: 'meta.template.lq',
					patterns: [{ include: '#templateBody' }],
				},
			],
		},
	],
	version: LQ_VERSION,
}
writeFileSync(join(outDir, 'lq.injection.tmLanguage.json'), JSON.stringify(injection, null, 2))

// vsce warns without a packaging fence: only ship what the extension host
// needs, never sourcemaps or the TS Server plugin sources.
writeFileSync(
	join(outDir, '.vscodeignore'),
	['dist/extension.js.map', 'dist/**/*.map', '.gitignore', ''].join('\n')
)

writeFileSync(
	join(outDir, 'language-configuration.json'),
	JSON.stringify(
		{
			comments: { lineComment: '//', blockComment: ['/*', '*/'] },
			brackets: [
				['{', '}'],
				['[', ']'],
				['(', ')'],
			],
			autoClosingPairs: [
				{ open: '{', close: '}' },
				{ open: '[', close: ']' },
				{ open: '(', close: ')' },
				{ open: '`', close: '`', notIn: ['string'] },
			],
			surroundingPairs: [
				{ open: '{', close: '}' },
				{ open: '[', close: ']' },
				{ open: '(', close: ')' },
				{ open: '`', close: '`' },
			],
		},
		null,
		2
	)
)

writeFileSync(
	join(outDir, 'package.json'),
	JSON.stringify(
		{
			name: 'vscode-lq',
			displayName: 'linq.ts — LQ DSL',
			description:
				'Syntax highlighting, diagnostics, hover, and completion for linq.ts LQ queries in TypeScript and JavaScript.',
			publisher: 'emedware',
			icon: 'images/icon.png',
			version: LQ_VERSION,
			private: true,
			license: 'MIT',
			repository: { type: 'git', url: 'https://github.com/emedware/linq.ts.git' },
			engines: { vscode: '^1.85.0' },
			categories: ['Programming Languages'],
			main: './dist/extension.js',
			dependencies: { 'lq-editors': LQ_VERSION },
			activationEvents: [
				'onLanguage:typescript',
				'onLanguage:typescriptreact',
				'onLanguage:javascript',
			],
			contributes: {
				grammars: [
					{
						scopeName: 'inline.lq',
						path: './lq.injection.tmLanguage.json',
						injectTo: ['source.ts', 'source.tsx', 'source.js'],
					},
				],
				typescriptServerPlugins: [
					{
						name: 'lq-editors',
						enableForWorkspaceTypeScriptVersions: true,
					},
				],
				configuration: {
					title: 'LQ',
					properties: {
						'lq.tagName': {
							type: 'string',
							default: DEFAULT_TAG,
							description: 'Template tag scanned for lq queries (default "lq").',
						},
					},
				},
			},
		},
		null,
		2
	)
)
// Listing content and artwork have source files outside the generated directory.
for (const name of ['README.md', 'CHANGELOG.md', 'images/icon.png']) {
	mkdirSync(dirname(join(outDir, name)), { recursive: true })
	copyFileSync(join(root, 'vscode', name), join(outDir, name))
}
// MIT text lives at the repo root; the packed VSIX needs its own copy.
copyFileSync(join(root, '..', '..', 'LICENSE.md'), join(outDir, 'LICENSE.md'))
// biome-ignore lint/suspicious/noConsole: CLI script — stdout progress for the emitter.
console.log(`emitted vscode-lq v${LQ_VERSION}`)

// Bundle the extension host entry separately from `pnpm build` (which owns
// `dist/`): esbuild inlines the `@linq.ts/lq` workspace sources so the packed
// VSIX installs with no node_modules. `vscode` stays external (host API).
// Resolve LQ entrypoints from source explicitly: this app's tsconfig has no
// workspace paths, so package exports would otherwise bundle stale dist files.
execFileSync(
	process.execPath,
	[
		join(
			dirname(fileURLToPath(import.meta.url)),
			'..',
			'..',
			'..',
			'node_modules',
			'.pnpm',
			'esbuild@0.28.2',
			'node_modules',
			'esbuild',
			'bin',
			'esbuild'
		),
		'src/extension.ts',
		`--alias:@linq.ts/lq/plugin=${join(root, '../../packages/lq/src/plugin.ts')}`,
		`--alias:@linq.ts/lq/grammars=${join(root, '../../packages/lq/src/grammars.ts')}`,
		'--bundle',
		'--platform=node',
		'--format=cjs',
		'--external:vscode',
		'--outfile=generated/vscode-lq/dist/extension.js',
		'--sourcemap',
		'--log-level=warning',
	],
	{ cwd: root, stdio: 'inherit' }
)

// TS Server resolves contributed plugins from the extension's node_modules.
const pluginDir = join(outDir, 'node_modules', 'lq-editors')
mkdirSync(pluginDir, { recursive: true })
writeFileSync(
	join(pluginDir, 'package.json'),
	JSON.stringify(
		{
			name: 'lq-editors',
			version: LQ_VERSION,
			main: './index.js',
		},
		null,
		2
	)
)
execFileSync(
	process.execPath,
	[
		join(root, '../../node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/bin/esbuild'),
		'src/tsserver.ts',
		`--alias:@linq.ts/lq/plugin=${join(root, '../../packages/lq/src/plugin.ts')}`,
		`--alias:@linq.ts/lq/grammars=${join(root, '../../packages/lq/src/grammars.ts')}`,
		'--bundle',
		'--platform=node',
		'--format=cjs',
		'--footer:js=module.exports = module.exports.default;',
		`--outfile=${join(pluginDir, 'index.js')}`,
		'--log-level=warning',
	],
	{ cwd: root, stdio: 'inherit' }
)
