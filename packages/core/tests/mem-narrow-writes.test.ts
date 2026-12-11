import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'chai'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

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

const MEM = `import { MemStore } from './packages/core/src/mem'`

describe('narrow write plugins (3.2)', () => {
	it('mem-insert alone enables insert, rejects update', () => {
		const r = runChild(
			`${MEM}; import './packages/core/src/mem-insert'; ` +
				`const rows = [{ id: 1 }]; const t = MemStore.instance.from(rows); ` +
				`const n = await MemStore.instance.execute(t, { kind: 'insert', rows: [{ id: 2 }] }); ` +
				`let threw = ''; try { await MemStore.instance.execute(t, { kind: 'update', match: { id: 1 }, patch: { id: 9 } }); } catch (e) { threw = e.message; } ` +
				`console.log(JSON.stringify({ n, len: rows.length, hasUpdate: threw.includes('mem-update') }));`
		)
		expect(r.ok).to.equal(true)
		expect(r.output.trim().split('\n').pop()).to.equal('{"n":1,"len":2,"hasUpdate":true}')
	})

	it('mem-update alone patches, rejects delete', () => {
		const r = runChild(
			`${MEM}; import './packages/core/src/mem-update'; ` +
				`const rows = [{ id: 1, v: 1 }]; const t = MemStore.instance.from(rows); ` +
				`const n = await MemStore.instance.execute(t, { kind: 'update', match: { id: 1 }, patch: { v: 2 } }); ` +
				`let threw = ''; try { await MemStore.instance.execute(t, { kind: 'delete', match: { id: 1 } }); } catch (e) { threw = e.message; } ` +
				`console.log(JSON.stringify({ n, v: rows[0].v, hasDelete: threw.includes('mem-delete') }));`
		)
		expect(r.ok).to.equal(true)
		expect(r.output.trim().split('\n').pop()).to.equal('{"n":1,"v":2,"hasDelete":true}')
	})

	it('mem-delete alone removes, rejects insert', () => {
		const r = runChild(
			`${MEM}; import './packages/core/src/mem-delete'; ` +
				`const rows = [{ id: 1 }, { id: 2 }]; const t = MemStore.instance.from(rows); ` +
				`const n = await MemStore.instance.execute(t, { kind: 'delete', match: { id: 1 } }); ` +
				`let threw = ''; try { await MemStore.instance.execute(t, { kind: 'insert', rows: [{ id: 9 }] }); } catch (e) { threw = e.message; } ` +
				`console.log(JSON.stringify({ n, len: rows.length, hasInsert: threw.includes('mem-insert') }));`
		)
		expect(r.ok).to.equal(true)
		expect(r.output.trim().split('\n').pop()).to.equal('{"n":1,"len":1,"hasInsert":true}')
	})
})

describe('narrow merge plugin (3.3)', () => {
	it('mem-merge alone enables upsert/mergeFrom/deleteFrom, rejects insert/update/delete', () => {
		const r = runChild(
			`${MEM}; import './packages/core/src/mem-merge'; ` +
				`const rows = [{ id: 1, v: 1 }]; const t = MemStore.instance.from(rows); ` +
				`const u = await MemStore.instance.execute(t, { kind: 'upsert', match: { id: 1 }, insert: { id: 1, v: 0 }, patch: { v: 7 } }); ` +
				`const m = await MemStore.instance.execute(t, { kind: 'mergeFrom', source: MemStore.instance.from([{ id: 2, w: 3 }]), match: (a, b) => a.id === b.id, whenNotMatched: (s) => ({ id: s.id, v: s.w }) }); ` +
				`const d = await MemStore.instance.execute(t, { kind: 'deleteFrom', source: MemStore.instance.from([{ id: 1 }]), match: (a, b) => a.id === b.id }); ` +
				`let nProbe = 0; ` +
				`try { await MemStore.instance.execute(t, { kind: 'insert', rows: [] }); } catch (e) { if (e.message.includes('mem-insert')) nProbe++; } ` +
				`try { await MemStore.instance.execute(t, { kind: 'update', match: { id: -1 }, patch: {} }); } catch (e) { if (e.message.includes('mem-update')) nProbe++; } ` +
				`try { await MemStore.instance.execute(t, { kind: 'delete', match: { id: -1 } }); } catch (e) { if (e.message.includes('mem-delete')) nProbe++; } ` +
				`console.log(JSON.stringify({ u, m, d, ids: rows.map((x) => x.id), nProbe }));`
		)
		expect(r.ok).to.equal(true)
		expect(r.output.trim().split('\n').pop()).to.equal('{"u":1,"m":1,"d":1,"ids":[2],"nProbe":3}')
	})

	it('deleteFrom diagnostic names mem-merge, never mem-delete', () => {
		const r = runChild(
			`${MEM}; import './packages/core/src/mem-delete'; ` +
				`const rows = [{ id: 1 }]; const t = MemStore.instance.from(rows); ` +
				`try { await MemStore.instance.execute(t, { kind: 'deleteFrom', source: MemStore.instance.from([{ id: 1 }]), match: (a, b) => a.id === b.id }); console.log('NO-THROW'); } ` +
				`catch (e) { console.log('THREW:' + e.message); }`
		)
		expect(r.ok).to.equal(true)
		expect(r.output).to.include('THREW:')
		expect(r.output).to.include('mem-merge')
		expect(r.output).to.not.include('mem-delete')
	})
})
