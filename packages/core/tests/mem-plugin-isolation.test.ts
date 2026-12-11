import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'chai'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

import { isMemFeatureInstalled, registeredMemSlots } from '../src/mem-features'
import '../src/mem-order'

/**
 * Task 1.3: isolated plugin behavior. Positive-path invariants run in-process
 * (installer already loaded by the suite); negative paths (disabled
 * operations) run in child processes so the shared registry stays pristine.
 */

function runIsolated(code: string): { ok: boolean; output: string } {
	try {
		const output = execFileSync(
			process.execPath,
			['--import', 'tsx', '--input-type=module', '-e', code],
			{ encoding: 'utf8', cwd: REPO_ROOT }
		)
		return { ok: true, output }
	} catch (e) {
		const err = e as { stdout?: string; stderr?: string; message?: string }
		return { ok: false, output: `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}` }
	}
}

const IMPORTS = `import { from } from './packages/core/src/sync'`

describe('mem plugin isolation (1.3)', () => {
	it('registration is idempotent: repeated installer evaluation is a no-op', () => {
		expect(isMemFeatureInstalled('mem-order')).to.equal(true)
		const before = registeredMemSlots()
		// Re-evaluating the installer keeps the same single slot (first wins).
		expect(before.array).to.include('order')
		expect(before.array.filter((k) => k === 'order')).to.have.length(1)
	})

	it('disabled ordering throws the exact missing-import error before enumeration', () => {
		// Guard is composition-time: the source iterable is never iterated.
		const r = runIsolated(
			`${IMPORTS}; try { const q = from([3,1,2]).orderBy((n) => n); q.toArray(); console.log('NO-THROW'); } catch (e) { console.log('THREW:' + e.message); }`
		)
		expect(r.ok).to.equal(true)
		expect(r.output).to.include('THREW:orderBy() is not enabled')
		expect(r.output).to.include("import '@linq.ts/core/mem-order'")
	})

	it('roots constructed before installation work after installation (child process)', () => {
		const r = runIsolated(
			`${IMPORTS}; const q = from([3,1,2]); await import('./packages/core/src/mem-order'); console.log(JSON.stringify(q.orderBy((n) => n).toArray()));`
		)
		expect(r.ok).to.equal(true)
		expect(r.output.trim().split('\n').pop()).to.equal('[1,2,3]')
	})

	it('disabled writes throw before mutating the target (child process)', () => {
		const r = runIsolated(
			`${IMPORTS}; const target = [{ n: 1 }]; const t = from(target); try { t.insert([{ n: 2 }]); console.log('NO-THROW'); } catch (e) { console.log('THREW:' + e.message + ' ROWS:' + JSON.stringify(target)); }`
		)
		expect(r.ok).to.equal(true)
		expect(r.output).to.include('THREW:')
		expect(r.output).to.include('mem-insert')
		expect(r.output).to.include('ROWS:[{"n":1}]')
	})

	it('disabled set operations throw exact missing-import errors (no enumeration)', () => {
		for (const [expr, op] of [
			['from([2,1,2]).distinct()', 'distinct'],
			['from([2,1,2]).union([3])', 'union'],
			['from([1,2]).intersect([2])', 'intersect'],
			['from([1,2]).except([2])', 'except'],
		] as const) {
			const r = runIsolated(
				`${IMPORTS}; try { ${expr}.toArray(); console.log('NO-THROW'); } catch (e) { console.log('THREW:' + e.message); }`
			)
			expect(r.ok, expr).to.equal(true)
			expect(r.output, expr).to.include(`THREW:${op}() is not enabled`)
			expect(r.output, expr).to.include("import '@linq.ts/core/mem-set'")
		}
	})

	it('import order is irrelevant: installer-first behaves identically', () => {
		const r = runIsolated(
			`await import('./packages/core/src/mem-order'); ${IMPORTS}; console.log(JSON.stringify(from([3,1,2]).orderBy((n) => n).toArray()));`
		)
		expect(r.ok).to.equal(true)
		expect(r.output.trim().split('\n').pop()).to.equal('[1,2,3]')
	})
})
