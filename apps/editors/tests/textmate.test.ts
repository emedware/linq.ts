import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'chai'
import { loadWASM, OnigScanner, OnigString } from 'vscode-oniguruma'
import { INITIAL, Registry } from 'vscode-textmate'

const require = createRequire(import.meta.url)

describe('shipped LQ injection with VSCode TypeScript tokenization', () => {
	it('keeps the quoted opener a string, without leaking into following lines', async () => {
		await loadWASM(readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer)
		const host = JSON.parse(
			readFileSync(new URL('./fixtures/TypeScript.tmLanguage.json', import.meta.url), 'utf8')
		)
		const injection = JSON.parse(
			readFileSync(
				join(
					process.env.LQ_TEST_EXTENSION_DIR ??
						fileURLToPath(new URL('../generated/vscode-lq/', import.meta.url)),
					'lq.injection.tmLanguage.json'
				),
				'utf8'
			)
		)
		const registry = new Registry({
			onigLib: Promise.resolve({
				createOnigScanner: (patterns) => new OnigScanner(patterns),
				createOnigString: (text) => new OnigString(text),
			}),
			loadGrammar: async (scope) =>
				scope === 'source.ts' ? host : scope === 'inline.lq' ? injection : null,
			getInjections: (scope) => (scope === 'source.ts' ? ['inline.lq'] : []),
		})
		try {
			const grammar = await registry.loadGrammar('source.ts')
			expect(grammar).not.to.equal(null)
			const lines = [
				"expect(diags[0].start).to.be.greaterThanOrEqual(badOp.indexOf('lq`'))",
				'const after = 1',
				'const q = lq`from u in ${users} select u`',
			]
			let stack = INITIAL
			for (const [index, line] of lines.entries()) {
				const result = grammar!.tokenizeLine(line, stack)
				stack = result.ruleStack
				const lqTokens = result.tokens.filter((token) =>
					token.scopes.some((scope) => scope.endsWith('.lq'))
				)
				if (index < 2) expect(lqTokens, line).to.deep.equal([])
				else {
					expect(
						result.tokens.some((token) => token.scopes.includes('keyword.clause.lq')),
						'real query clause scopes'
					).to.equal(true)
				}
				if (index === 0) {
					const token = result.tokens.find(
						(token) =>
							token.startIndex <= line.indexOf('lq`') && token.endIndex > line.indexOf('lq`')
					)
					expect(token?.scopes).to.include('string.quoted.single.ts')
				}
			}
			const corpus = readFileSync(
				new URL('../../../packages/lq/tests/lq-acceptance-corpus.test.ts', import.meta.url),
				'utf8'
			)
			stack = INITIAL
			let checkedAssertion = false
			for (const line of corpus.split('\n')) {
				const result = grammar!.tokenizeLine(line, stack)
				stack = result.ruleStack
				if (!line.includes("badOp.indexOf('lq`')")) continue
				checkedAssertion = true
				expect(
					result.tokens.filter((token) => token.scopes.some((scope) => scope.endsWith('.lq'))),
					'actual corpus assertion scopes'
				).to.deep.equal([])
			}
			expect(checkedAssertion).to.equal(true)
		} finally {
			registry.dispose()
		}
	})
})
