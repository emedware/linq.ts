import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'chai'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const extensionDir =
	process.env.LQ_TEST_EXTENSION_DIR ??
	fileURLToPath(new URL('../generated/vscode-lq/', import.meta.url))

describe('packaged TS Server plugin', () => {
	it('loads as a factory and produces serializable diagnostics for unsaved queries', () => {
		const init = require(join(extensionDir, 'node_modules/lq-editors'))
		expect(init).to.be.a('function')
		for (const query of [
			'from c in ${customers} fro o in c.orders where c.name =!= ${"a"} select o.total',
			'from c in ${customers} where c.name =!= ${"a"} select c',
		]) {
			const fileName = '/query.ts'
			const source = `const q = lq\`${query}\``
			const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest)
			const service = init({ typescript: ts }).create({
				languageService: { getSemanticDiagnostics: () => [] },
				languageServiceHost: {
					readFile: () => 'const q = lq`from c in ${customers} select c`',
					getScriptSnapshot: () => ts.ScriptSnapshot.fromString(source),
				},
				project: {
					getLanguageService: () => ({ getProgram: () => ({ getSourceFile: () => sf }) }),
				},
			})
			const diagnostics: ts.Diagnostic[] = service.getSemanticDiagnostics(fileName)
			expect(diagnostics.length).to.be.greaterThan(0)
			for (const diagnostic of diagnostics) {
				expect(diagnostic.file).to.equal(sf)
				expect(diagnostic.start).to.be.a('number')
				expect(
					ts.formatDiagnostics([diagnostic], {
						getCanonicalFileName: (f) => f,
						getCurrentDirectory: () => '/',
						getNewLine: () => '\n',
					})
				).to.contain('error TS60100')
			}
		}
	})
})

describe('packaged plugin navigation surface (definition, fixes, rename)', () => {
	const BT = String.fromCharCode(96)
	it('exposes definition, code-fix, and rename entry points', () => {
		const init = require(join(extensionDir, 'node_modules/lq-editors'))
		const source = `const q = lq${BT}from u in \${x} select u${BT}\nconst y = 1`
		const sf = ts.createSourceFile('/query.ts', source, ts.ScriptTarget.Latest)
		const service = init({ typescript: ts }).create({
			languageService: {
				getSemanticDiagnostics: () => [],
				getDefinitionAtPosition: () => [
					{ fileName: '/query.ts', textSpan: { start: 0, length: 1 } },
				],
				getDefinitionAndBoundSpan: () => ({
					definitions: [{ fileName: '/query.ts', textSpan: { start: 0, length: 1 } }],
					textSpan: { start: 0, length: 1 },
				}),
				getCodeFixesAtPosition: () => [
					{ fixName: 'nativeFix', description: 'native', changes: [] },
				],
				getRenameInfo: () => ({ canRename: false, localizedErrorMessage: 'native' }),
				findRenameLocations: () => [],
			},
			languageServiceHost: {
				readFile: () => source,
				getScriptSnapshot: () => ts.ScriptSnapshot.fromString(source),
			},
			project: {
				getLanguageService: () => ({ getProgram: () => ({ getSourceFile: () => sf }) }),
			},
		})
		// No program type info: LQ navigation declines, native results pass through.
		expect(service.getDefinitionAtPosition('/query.ts', source.length - 1)).to.deep.equal([
			{ fileName: '/query.ts', textSpan: { start: 0, length: 1 } },
		])
		expect(service.getDefinitionAndBoundSpan('/query.ts', source.length - 1)).to.deep.equal({
			definitions: [{ fileName: '/query.ts', textSpan: { start: 0, length: 1 } }],
			textSpan: { start: 0, length: 1 },
		})
		expect(service.getCodeFixesAtPosition('/query.ts', 0, 1, [60100])).to.deep.equal([
			{ fixName: 'nativeFix', description: 'native', changes: [] },
		])
		expect(service.getRenameInfo('/query.ts', source.length - 1)).to.deep.equal({
			canRename: false,
			localizedErrorMessage: 'native',
		})
		expect(service.findRenameLocations('/query.ts', source.length - 1)).to.deep.equal([])
	})
})

describe('packaged plugin precise ranges, hover, completion, delegation', () => {
	const BT = String.fromCharCode(96)
	function packagedService(source: string) {
		const init = require(join(extensionDir, 'node_modules/lq-editors'))
		const fileName = '/query.ts'
		const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest)
		const nativeQuick = { kind: 'native', kindModifiers: '', textSpan: { start: 0, length: 1 } }
		const nativeComplete = { entries: [{ name: 'nativeEntry', kind: 'property' }] }
		const service = init({ typescript: ts }).create({
			languageService: {
				getSemanticDiagnostics: () => [],
				getQuickInfoAtPosition: () => nativeQuick,
				getCompletionsAtPosition: () => nativeComplete,
			},
			languageServiceHost: {
				readFile: () => source,
				getScriptSnapshot: () => ts.ScriptSnapshot.fromString(source),
			},
			project: {
				getLanguageService: () => ({ getProgram: () => ({ getSourceFile: () => sf }) }),
			},
		})
		return { service, fileName }
	}
	it('ignores a quoted tag opener in both shipped scanner consumers', () => {
		const extension = require(join(extensionDir, 'dist/extension.js'))
		const example = "expect(diags[0].start).to.be.greaterThanOrEqual(badOp.indexOf('lq`'))"
		const query = 'const q = lq`from u in ${users} where missing > 0 select u`'
		const source = `${example}\n${query}`
		const tokens = extension.computeSemanticTokens(source, 'lq', extension.makeLegend()).data
		expect(tokens.length).to.be.greaterThan(0)
		// The first token must be on the real query line, never inside the
		// quoted assertion above it.
		expect(tokens[0]).to.equal(1)
		expect(
			extension.computeSemanticTokens(example, 'lq', extension.makeLegend()).data
		).to.deep.equal([])
		const { service, fileName } = packagedService(source)
		const diagnostics = service.getSemanticDiagnostics(fileName) as ts.Diagnostic[]
		expect(diagnostics.length).to.be.greaterThan(0)
		for (const diagnostic of diagnostics) {
			expect(diagnostic.start).to.be.greaterThanOrEqual(example.length + 1)
		}
		const corpus = readFileSync(
			new URL('../../../packages/lq/tests/lq-acceptance-corpus.test.ts', import.meta.url),
			'utf8'
		)
		const assertionLine = corpus
			.split('\n')
			.findIndex((line) => line.includes("badOp.indexOf('lq`')"))
		expect(assertionLine).to.be.greaterThan(-1)
		const corpusTokens = extension.computeSemanticTokens(corpus, 'lq', extension.makeLegend()).data
		for (let i = 0; i < corpusTokens.length; i += 5) {
			expect(corpusTokens[i], 'no semantic overlay on actual assertion').not.to.equal(assertionLine)
		}
	})
	it('reports precise ranges from the shipped bundle', () => {
		const source = `const q = lq${BT}from u in \${x} where u.age =! 1 select u${BT}`
		const { service, fileName } = packagedService(source)
		const diagnostics = service.getSemanticDiagnostics(fileName) as ts.Diagnostic[]
		expect(diagnostics.length).to.be.greaterThan(0)
		for (const d of diagnostics) {
			expect(d.start).to.be.a('number')
			expect((d.start ?? 0) >= source.indexOf('lq`'), 'range inside template').to.equal(true)
			expect(
				(d.start ?? 0) + (d.length ?? 0) <= source.lastIndexOf(BT) + 1,
				'range inside template'
			).to.equal(true)
		}
	})
	it('delegates hover/completion to native from the shipped bundle', () => {
		const source = `const q = lq${BT}from u in \${x} select u${BT}\nconst y = 1`
		const { service, fileName } = packagedService(source)
		// No program type info in this fixture (getProgram has no checker),
		// so LQ hover/completion decline and native results pass through.
		expect(service.getQuickInfoAtPosition(fileName, source.length - 1)).to.deep.equal({
			kind: 'native',
			kindModifiers: '',
			textSpan: { start: 0, length: 1 },
		})
		expect(service.getCompletionsAtPosition(fileName, source.length - 1, {})).to.deep.equal({
			entries: [{ name: 'nativeEntry', kind: 'property' }],
		})
	})
})

describe('packaged plugin configuration', () => {
	it('receives VS Code configuration at the module hook for an existing service', () => {
		const factory = require(join(extensionDir, 'node_modules/lq-editors'))
		const plugin = factory({ typescript: ts })
		const fileName = '/query.ts'
		const source = 'const q = linq`from u in ${users} where missing > 0 select u`'
		const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest)
		const service = plugin.create({
			languageService: { getSemanticDiagnostics: () => [] },
			languageServiceHost: { getScriptSnapshot: () => ts.ScriptSnapshot.fromString(source) },
			project: { getLanguageService: () => ({ getProgram: () => ({ getSourceFile: () => sf }) }) },
		})
		expect(service.getSemanticDiagnostics(fileName)).to.have.length(0)
		plugin.onConfigurationChanged({ tagName: 'linq' })
		expect(service.getSemanticDiagnostics(fileName)).to.have.length(1)
		plugin.onConfigurationChanged({ tagName: 'lq' })
		expect(service.getSemanticDiagnostics(fileName)).to.have.length(0)
	})
})
