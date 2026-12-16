/**
 * Regression: `compileBody` emits `__emit.from(...)` (the build plugin
 * splices the namespace import into host files, but the playground calls
 * `compileBody` directly). `runLq` must bind `__emit` in its eval scope —
 * otherwise every run fails with the misleading
 * `__emit is not defined — declare "__emit" in scope`.
 */

import { from } from '@linq.ts/core'
import { parsePredicate } from '@linq.ts/core/provide'
import { describePlan, extractKeyRange } from '@linq.ts/idb'
import { KnexStore } from '@linq.ts/knex'
import { LqSyntaxError } from '@linq.ts/lq'
import * as emitModule from '@linq.ts/lq/emit'
import { compileBody, parseLqBody, splitFromFragment } from '@linq.ts/lq/plugin'
import { expect } from 'chai'
import { type PlaygroundModules, runJs, runLq } from '../src/lib/playground/runner.js'
import { sampleQueries, sampleRows } from '../src/lib/playground/samples.js'
import { createStubKnex } from '../src/lib/playground/stub-knex.js'

function testMods(): PlaygroundModules {
	return {
		formatJs: async (js) => js,
		formatSql: async (sql) => sql,
		parsePredicate: parsePredicate as PlaygroundModules['parsePredicate'],
		extractKeyRange: extractKeyRange as PlaygroundModules['extractKeyRange'],
		describePlan: describePlan as PlaygroundModules['describePlan'],
		compileBody: compileBody as unknown as PlaygroundModules['compileBody'],
		emit: emitModule as Record<string, unknown>,
		splitFromFragment,
		LqSyntaxError: LqSyntaxError as unknown as PlaygroundModules['LqSyntaxError'],
		parseLqBody: parseLqBody as unknown as PlaygroundModules['parseLqBody'],
		from,
		KnexStore: KnexStore as unknown as PlaygroundModules['KnexStore'],
		createStubKnex: () => createStubKnex(),
		sampleRows,
	}
}

describe('playground runner (__emit binding)', () => {
	it('runs the default sample lq → JS+SQL without "__emit is not defined"', async () => {
		const mods = testMods()
		const out = await runLq(mods, sampleQueries[0].lq)
		expect(out.error).to.equal(null)
		expect(out.js).to.contain('from(users)')
		expect(out.js).to.not.contain('__emit')
		expect(out.sql).to.contain('users')
		expect(out.rows).to.deep.equal(['Bob', 'Charlie', 'David'])
	})

	it('runs every bundled sample through runLq', async () => {
		const mods = testMods()
		for (const sample of sampleQueries) {
			const out = await runLq(mods, sample.lq)
			expect(out.error, sample.label).to.equal(null)
			expect(out.js, sample.label).to.not.contain('__emit.from')
			expect(out.rows.length, sample.label).to.be.greaterThan(0)
		}
	})

	it('round-trips: JS pane output runs through runJs', async () => {
		const mods = testMods()
		const lqOut = await runLq(mods, sampleQueries[0].lq)
		const jsOut = await runJs(mods, lqOut.js)
		expect(jsOut.sql).to.equal(lqOut.sql)
		expect(jsOut.rows).to.deep.equal(lqOut.rows)
	})

	it('still names a genuinely missing user identifier (not __emit)', async () => {
		const mods = testMods()
		let message = ''
		try {
			await runLq(mods, 'from u in ${users} where u.age > ${missingVar} select u.name')
		} catch (e) {
			message = (e as { message: string }).message
		}
		expect(message).to.contain('missingVar')
		expect(message).to.not.contain('declare "__emit"')
	})
})
