import { expect } from 'chai'
import { MemStore } from '../src/mem'
import '../src/mem-delete'
import '../src/mem-insert'
import '../src/mem-merge'
import '../src/mem-update'
import type { SyncMemTable } from '../src/mem-sync'
import { from as syncFrom } from '../src/sync'
import { SyncWriteOnlyQueryable, writeOptionsSync } from '../src/write-only-sync'

interface Child {
	id: number
	name: string
	age: number
	gifts: number
	dept?: string | null
}

function rows(): Child[] {
	return [
		{ id: 1, name: 'a', age: 11, gifts: 1, dept: 'HR' },
		{ id: 2, name: 'b', age: 9, gifts: 2, dept: null },
		{ id: 3, name: 'c', age: 12, gifts: 3, dept: 'HR' },
	]
}

function throwsSync(fn: () => unknown, part: string): void {
	try {
		fn()
	} catch (e) {
		expect(String((e as Error)?.message ?? e)).to.contain(part)
		return
	}
	expect.fail(`expected error containing: ${part}`)
}

describe('sync-cud parity', () => {
	it('sync table from array: update returns count synchronously', () => {
		const live = rows()
		const t = syncFrom(live) as unknown as SyncMemTable<Child>
		const n = t.update({ id: 1 }, { age: 2 })
		expect(n).to.equal(1)
		expect(live.find((r) => r.id === 1)!.age).to.equal(2)
		expect(n).to.be.a('number')
		expect((n as unknown as { then?: unknown }).then).to.equal(undefined)
	})

	it('sync/async flavors match the same rows with defined-patch rule', async () => {
		const liveSync = rows()
		const liveAsync = rows()
		const st = syncFrom(liveSync) as unknown as SyncMemTable<Child>
		const at = MemStore.instance.from(liveAsync)
		const affectedSync = st.updateGet({ dept: 'HR' }, (c) => ({ gifts: c.gifts + 1 }))
		const affectedAsync = await MemStore.instance.executeReturning(at, {
			kind: 'update',
			match: { dept: 'HR' },
			patch: (c) => ({ gifts: c.gifts + 1 }),
		})
		expect(affectedSync.map((r) => r.id)).to.deep.equal(affectedAsync.map((r) => r.id))
		expect(affectedSync).to.deep.equal([...affectedAsync])
	})

	it('insert/update/delete/upsert parity, expected one, allowFullTable, Set backing', () => {
		const live = rows()
		const t = syncFrom(live) as unknown as SyncMemTable<Child>
		expect(t.insert([{ id: 4, name: 'd', age: 5, gifts: 0 }])).to.equal(1)
		expect(live).to.have.length(4)
		const out = t.insertGet([{ id: 5, name: 'e', age: 6, gifts: 0 }])
		expect(out).to.have.length(1)
		;(out[0] as Child).name = 'MUT'
		expect(live[4].name).to.equal('e')
		expect(t.update({ dept: null }, { gifts: 99 })).to.equal(1)
		throwsSync(() => t.delete({ id: 99 }, { expected: 'one' }), 'one')
		throwsSync(() => t.update({}, { gifts: 0 }), 'allowFullTable')
		expect(t.delete({}, { allowFullTable: true })).to.equal(5)
		const live2 = rows()
		const t2 = syncFrom(live2) as unknown as SyncMemTable<Child>
		expect(t2.upsert({ id: 1 }, { id: 1, name: 'n', age: 1, gifts: 0 }, { name: 'a2' })).to.equal(1)
		expect(live2.find((r) => r.id === 1)!.name).to.equal('a2')
		expect(t2.upsert({ id: 9 }, { id: 9, name: 'n', age: 7, gifts: 0 }, { name: 'x' })).to.equal(1)
		expect(live2).to.have.length(4)
		const set = new Set<Child>(rows())
		const ts = syncFrom(set) as unknown as SyncMemTable<Child>
		expect(ts.update({ id: 2 }, { gifts: 20 })).to.equal(1)
		expect([...set].find((r) => r.id === 2)!.gifts).to.equal(20)
		expect(ts.delete({ id: 1 })).to.equal(1)
		expect(set.size).to.equal(2)
	})

	it('mergeFrom/deleteFrom parity on arrays and Sets', () => {
		const live = rows()
		const t = syncFrom(live) as unknown as SyncMemTable<Child>
		const n = t.mergeFrom(syncFrom([{ id: 1, total: 10 }]), (tgt, src) => tgt.id === src.id, {
			whenMatched: (_t, s) => ({ gifts: s.total }),
			whenNotMatched: (s) => ({ id: s.id, name: 'n', age: 0, gifts: s.total }),
		})
		expect(n).to.equal(1)
		expect(live.find((r) => r.id === 1)!.gifts).to.equal(10)
		const live2 = rows()
		const t2 = syncFrom(live2) as unknown as SyncMemTable<Child>
		expect(
			t2.deleteFrom(syncFrom([{ id: 1 }, { id: 3 }]), (tgt, src) => tgt.id === src.id)
		).to.equal(2)
		expect(live2.map((r) => r.id)).to.deep.equal([2])
		const set = new Set<Child>(rows())
		const ts = syncFrom(set) as unknown as SyncMemTable<Child>
		expect(
			ts.mergeFrom(syncFrom([{ id: 2, total: 42 }]), (tgt, src) => tgt.id === src.id, {
				whenMatched: (_t, s) => ({ gifts: s.total }),
				whenNotMatched: (s) => ({ id: s.id, name: 'n', age: 0, gifts: s.total }),
			})
		).to.equal(1)
	})

	it('array/set sources are tables post-opt-in (verbs present, kind checked at execution)', () => {
		// This file uses narrow write imports, so the thin shells execute
		// without the retired monolithic module. (Shells without any write
		// plugin are covered by the no-opt-in fixture bundle test.)
		const q = syncFrom([1, 2, 3]) as unknown as SyncMemTable<Child>
		expect((q as unknown as { insert?: unknown }).insert).to.be.a('function')
		// Table-always: mixed/nullish collections are tables too — the runner
		// kind-checks at execution (`assertScalarInsertable`), not at `from`.
		const mixed = syncFrom([1, 'a'] as unknown as number[]) as unknown as SyncMemTable<Child>
		expect((mixed as unknown as { insert?: unknown }).insert).to.be.a('function')
	})

	it('scalar insert appends homogeneous rows, rejects kind mismatch', () => {
		const target = new Set<number>()
		const t = syncFrom(target) as unknown as SyncMemTable<Child>
		expect(t.insert([2, 4] as never[]) as unknown as number).to.equal(2)
		expect([...target]).to.deep.equal([2, 4])
		expect(() =>
			(t as unknown as { insert: (r: unknown[]) => number }).insert([{ n: 1 }])
		).to.throw(/scalar table accepts only scalar rows/)
		const objTarget = new Set<{ n: number }>([{ n: 1 }])
		const ot = syncFrom(objTarget) as unknown as SyncMemTable<Child>
		expect(() => (ot as unknown as { insert: (r: unknown[]) => number }).insert([2])).to.throw(
			/scalar rows into an object table/
		)
	})

	it('sync write-only queryable: rows-then-count reuse, count-then-rows rejection, failure retention', () => {
		let runs = 0
		const src = new SyncWriteOnlyQueryable<Child>({
			runCount: () => {
				runs++
				return 2
			},
			runRows: () => {
				runs++
				return [
					{ id: 1, name: 'a', age: 1, gifts: 0 },
					{ id: 2, name: 'b', age: 2, gifts: 0 },
				]
			},
		})
		const rowsOut = src.toArray()
		expect(rowsOut).to.have.length(2)
		expect(src.count()).to.equal(2)
		expect(runs).to.equal(1)
		rowsOut[0].name = 'MUT'
		expect(src.toArray()[0].name).to.equal('a')
		let runs2 = 0
		const src2 = new SyncWriteOnlyQueryable<Child>({
			runCount: () => {
				runs2++
				return 1
			},
			runRows: () => {
				runs2++
				return [{ id: 1, name: 'a', age: 1, gifts: 0 }]
			},
		})
		expect(src2.count()).to.equal(1)
		throwsSync(() => src2.toArray(), 'count mode')
		expect(runs2).to.equal(1)
		let runs3 = 0
		const src3 = new SyncWriteOnlyQueryable<Child>({
			runCount: () => {
				runs3++
				throw new Error('boom')
			},
			runRows: () => {
				runs3++
				throw new Error('boom')
			},
		})
		throwsSync(() => src3.count(), 'boom')
		throwsSync(() => src3.count(), 'boom')
		expect(runs3).to.equal(1)
		throwsSync(() => src3.where({ id: 1 }), 'not supported')
		for (const op of [
			'reverse',
			'append',
			'prepend',
			'skipWhile',
			'takeWhile',
			'skipLast',
			'takeLast',
			'chunk',
			'zip',
		] as const) {
			expect((src as unknown as Record<string, unknown>)[op], op).to.be.a('function')
			throwsSync(
				() =>
					(src as unknown as Record<string, (...a: never[]) => unknown>)[op](...([] as never[])),
				'write-only'
			)
		}
		expect(runs3).to.equal(1)
		expect(runs3).to.equal(1)
		expect((src as unknown as { then?: unknown }).then).to.equal(undefined)
	})

	it('sync writeOptions: read-source and post-execution rejection', () => {
		throwsSync(() => writeOptionsSync(syncFrom([1, 2, 3]), { allowFullTable: true }), 'pending')
		const src = new SyncWriteOnlyQueryable<Child>({
			runCount: () => 1,
			runRows: () => [{ id: 1, name: 'a', age: 1, gifts: 0 }],
		})
		writeOptionsSync(src, { allowFullTable: true })
		expect(src.pendingWriteOptions.options).to.deep.equal({ allowFullTable: true })
		src.count()
		throwsSync(() => writeOptionsSync(src, { allowFullTable: true }), 'after execution')
	})
})
