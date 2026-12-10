import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'chai'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const src = join(root, 'src')

/**
 * Bundle gate: the default bundle stays runner-free. Only the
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
	'query.ts',
	'table.ts',
	'store.ts',
	'mem-linq.ts',
	'cross-join.ts',
	'join-seam.ts',
	'join-spec.ts',
]

/** Every narrow plugin subpath plus the side-effect-only umbrella. */
const PLUGIN_SUBPATHS = [
	'mem',
	'mem-order',
	'mem-set',
	'mem-group',
	'mem-join',
	'mem-aggregate',
	'mem-sequence',
	'mem-insert',
	'mem-update',
	'mem-delete',
	'mem-merge',
	'mem-transaction',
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

describe('transparent-join-across bundle gate', () => {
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

describe('memory plugin packaging (4.1)', () => {
	it('package.json maps every plugin subpath to ESM/CJS/types (no mem-cud)', () => {
		const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
			exports: Record<string, { types: string; import: string; require: string }>
		}
		expect(pkg.exports['./mem-cud'], 'removed public subpath').to.equal(undefined)
		for (const sub of PLUGIN_SUBPATHS) {
			const entry = pkg.exports[`./${sub}`]
			expect(entry, `./${sub} export`).to.be.an('object')
			expect(entry.types, `./${sub} types`).to.match(/\.d\.ts$/)
			expect(entry.import, `./${sub} import`).to.match(/\.js$/)
			expect(entry.require, `./${sub} require`).to.match(/\.cjs$/)
		}
	})

	it('tsdown builds every plugin entrypoint, and dist drops mem-cud', async () => {
		const { readdir } = await import('node:fs/promises')
		const files = new Set(await readdir(join(root, 'dist')))
		expect(files.has('mem-cud.js'), 'no mem-cud ESM output').to.equal(false)
		expect(files.has('mem-cud.cjs'), 'no mem-cud CJS output').to.equal(false)
		for (const sub of PLUGIN_SUBPATHS) {
			// `mem` umbrella builds from `mem-all.ts` (subpath name ≠ file name).
			const stem = sub === 'mem' ? 'mem-all' : sub
			expect(files.has(`${stem}.js`), `${stem}.js`).to.equal(true)
			expect(files.has(`${stem}.cjs`), `${stem}.cjs`).to.equal(true)
			expect(files.has(`${stem}.d.ts`), `${stem}.d.ts`).to.equal(true)
		}
	})

	it('umbrella is export-free: side-effect-only, no value surface', () => {
		const code = readFileSync(join(src, 'mem-all.ts'), 'utf8')
		expect(code).to.not.match(/^export\s+(const|let|var|function|class|default)/m)
		expect(code).to.not.match(/^export\s*\{[^}]*\}/m)
		expect(code).to.match(/^import\s+['"]/m)
	})

	it('no remaining source value-import references the retired mem-cud subpath', () => {
		const { execFileSync } = require('node:child_process') as typeof import('node:child_process')
		let out = ''
		try {
			out = execFileSync(
				'grep',
				[
					'-rn',
					'-E',
					String.raw`from\s+['"]@linq\.ts/core/mem-cud['"]|from\s+['"]\./mem-cud['"]|require\(['"]@linq\.ts/core/mem-cud['"]\)|require\(['"]\./mem-cud['"]\)`,
					join(src),
				],
				{ encoding: 'utf8' }
			)
		} catch {
			out = '' // grep exits 1 on no matches
		}
		expect(out.trim(), `mem-cud references:\n${out}`).to.equal('')
	})
})
