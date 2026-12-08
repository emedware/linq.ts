/**
 * One shared test asserting every `expressionRules()` name maps to a token.
 * Browser-agnostic (no CodeMirror runtime — only the mapping table, which
 * is the drift contract).
 */

import { expressionRules } from '@linq.ts/lq/grammars'
import { expect } from 'chai'
import { LQ_RULE_NAMES, tokenForRule } from '../src/lib/playground/lq-lang.js'

describe('playground lq language', () => {
	it('maps every expressionRules() name to a token', () => {
		const rules = expressionRules()
		expect(rules.map((r) => r.name)).to.deep.equal([...LQ_RULE_NAMES])
		for (const name of LQ_RULE_NAMES) {
			expect(tokenForRule(name), `rule ${name} must map to a token`).to.not.equal('meta')
		}
	})
})
