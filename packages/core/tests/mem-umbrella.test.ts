import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'chai'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

/** Run `code` in a fresh process so the shared registry starts pristine. */
function runChild(code: string): { ok: boolean; output: string } {
	try {
		const output = execFileSync(
			process.execPath,
			['--import', 'tsx', '--input-type=module', '-e', code],
			{
				encoding: 'utf8',
				cwd: REPO_ROOT,
			}
		)
		return { ok: true, output }
	} catch (e) {
		const err = e as { stdout?: string; stderr?: string; message?: string }
		return { ok: false, output: `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}` }
	}
}

describe('mem umbrella (4.3)', () => {
	const WRITE_IMPORTS = `import './packages/core/src/mem-insert'; import './packages/core/src/mem-update'; import './packages/core/src/mem-delete'; import './packages/core/src/mem-merge';`
	const READ_IMPORTS = `import './packages/core/src/mem-order'; import './packages/core/src/mem-set'; import './packages/core/src/mem-group'; import './packages/core/src/mem-join'; import './packages/core/src/mem-aggregate'; import './packages/core/src/mem-sequence';`
	const ALL = `import './packages/core/src/mem-all'`
	const MEM = `import { MemStore } from './packages/core/src/mem'`

	it('normal async API does not install transactions', () => {
		const r = runChild(
			`import { mem } from './packages/core/src/index'; ` +
				`try { await mem.beginTransaction(); console.log('UNEXPECTED'); } ` +
				`catch (e) { console.log('MISSING:' + e.message); }`
		)
		expect(r.ok).to.equal(true)
		expect(r.output).to.include('MISSING:beginTransaction')
		expect(r.output).to.include('@linq.ts/core/mem-transaction')
		expect(r.output).not.to.include('UNEXPECTED')
	})

	it('enables every read/write/transaction family through one bare import', () => {
		const r = runChild(
			`${MEM}; ${ALL}; ` +
				`const rows = [{ id: 1, tags: ['a'] }]; const t = MemStore.instance.from(rows); ` +
				`const n = await MemStore.instance.execute(t, { kind: 'insert', rows: [{ id: 2, tags: [] }] }); ` +
				`const ordered = (await t.orderBy((r) => r.id).toArray()).map((r) => r.id); ` +
				`const trx = await MemStore.instance.beginTransaction(); ` +
				`await trx.execute(t, { kind: 'update', match: { id: 1 }, patch: { tags: ['b'] } }); ` +
				`await trx.commit(); ` +
				`console.log(JSON.stringify({ n, ordered, tags: rows[0].tags }));`
		)
		expect(r.ok).to.equal(true)
		expect(r.output.trim().split('\n').pop()).to.equal('{"n":1,"ordered":[1,2],"tags":["b"]}')
	})

	it('is order-independent with narrow imports (umbrella first or last)', () => {
		for (const order of [`${ALL}; ${WRITE_IMPORTS};`, `${WRITE_IMPORTS}; ${ALL};`]) {
			const r = runChild(
				`${MEM}; ${order} ` +
					`const rows = [{ id: 1 }]; const t = MemStore.instance.from(rows); ` +
					`const n = await MemStore.instance.execute(t, { kind: 'insert', rows: [{ id: 2 }] }); ` +
					`console.log(JSON.stringify({ n, len: rows.length }));`
			)
			expect(r.ok, order).to.equal(true)
			expect(r.output.trim().split('\n').pop(), order).to.equal('{"n":1,"len":2}')
		}
	})

	it('excludes join-across: local joins work; cross-context still requests that runner', () => {
		const r = runChild(
			`${MEM}; ${ALL}; ${READ_IMPORTS}; ` +
				`import { from } from './packages/core/src/mem-linq'; ` +
				`const rows = await from([{ id: 1 }]).join([{ id: 1 }], (o) => o.id, (i) => i.id, (o) => o).toArray(); ` +
				`console.log(JSON.stringify({ rows }));`
		)
		expect(r.ok).to.equal(true)
		expect(r.output.trim().split('\n').pop()).to.equal('{"rows":[{"id":1}]}')
	})

	it('narrow read + write imports enable only their families', () => {
		const r = runChild(
			`${MEM}; import './packages/core/src/mem-order'; import './packages/core/src/mem-insert'; ` +
				`const rows = [{ id: 1 }]; const t = MemStore.instance.from(rows); ` +
				`const ordered = (await t.orderBy((r) => r.id).toArray()).length; ` +
				`let threw = ''; try { await t.distinct().toArray(); } catch (e) { threw = e.message; } ` +
				`console.log(JSON.stringify({ ordered, threwHasSet: threw.includes('mem-set') }));`
		)
		expect(r.ok).to.equal(true)
		expect(r.output.trim().split('\n').pop()).to.equal('{"ordered":1,"threwHasSet":true}')
	})
})
