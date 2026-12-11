import { createRequire } from 'node:module'
import { expect } from 'chai'
import ts from 'typescript'

const require = createRequire(import.meta.url)

describe('packaged TS Server plugin', () => {
	it('loads as a factory and produces serializable diagnostics for unsaved queries', () => {
		const init = require('../generated/vscode-lq/node_modules/lq-editors')
		expect(init).to.be.a('function')
		for (const query of [
			'from c in ${customers} fro o in c.orders where c.name =!= ${"a"} select o.total',
			'from c in ${customers} where c.name =!= ${"a"} select c',
		]) {
			const fileName = '/query.ts'
			const source = 'const q = lq`' + query + '`'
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
