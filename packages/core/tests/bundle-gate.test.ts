import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'chai'

const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '..', 'src')

/**
 * Bundle gate (Task 4.1): the default bundle stays runner-free. Only the
 * opt-in composition root (`join-install`, pulled by the `join-across-entry`
 * and `knex join-across` entries) may value-import the runner
 * (`join-across.ts`) or the entries themselves. Type-position references
 * (`import type`, `import('...')` in signatures) are erased and allowed
 * anywhere.
 */
const RUNNER_MODULES = ['join-across-entry', 'knex-join-across', './join-across', 'join-install']
const DEFAULT_BARRELS = [
	'index.ts',
	'provide.ts',
	'sync.ts',
	'mem-cud.ts',
	'query.ts',
	'table.ts',
	'store.ts',
	'mem-linq.ts',
	'cross-join.ts',
	'join-seam.ts',
	'join-spec.ts',
]

function valueImportsOf(file: string): string[] {
	const code = readFileSync(join(src, file), 'utf8')
	const out: string[] = []
	// Static value imports: `import ... from '...'` (not `import type`).
	for (const m of code.matchAll(/^import(?! type)(?:[^'"]*)from\s*['"]([^'"]+)['"]/gm)) {
		out.push(m[1])
	}
	// Re-export values: `export ... from '...'` (not `export type`).
	for (const m of code.matchAll(/^export(?! type)(?:[^'"]*)from\s*['"]([^'"]+)['"]/gm)) {
		out.push(m[1])
	}
	return out
}

describe('transparent-join-across bundle gate (4.1)', () => {
	for (const file of DEFAULT_BARRELS) {
		it(`${file} carries no runner value-import`, () => {
			const imports = valueImportsOf(file)
			for (const spec of imports) {
				for (const runner of RUNNER_MODULES) {
					expect(
						spec.includes(runner),
						`${file} value-imports '${spec}' (runner boundary leak)`
					).to.equal(false)
				}
			}
		})
	}

	it('entry owns the runner composition', () => {
		const entry = readFileSync(join(src, 'join-across-entry.ts'), 'utf8')
		expect(entry).to.contain('./join-install')
		expect(entry).to.contain('configureJoinAcross')
		const install = readFileSync(join(src, 'join-install.ts'), 'utf8')
		expect(install).to.contain('./join-across')
		expect(install).to.contain('installJoinAcrossResolver')
	})
})
