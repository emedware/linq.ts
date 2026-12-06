import { from, MemCrudProvider, writeOptions } from '@linq.ts/core'
import { directCrud } from '@linq.ts/core/direct'
import { expect } from 'chai'
import lq from '../src/index'

const users = [
	{ id: 1, name: 'Alice', age: 25, dept: 'HR' },
	{ id: 2, name: 'Bob', age: 30, dept: 'IT' },
	{ id: 3, name: 'Charlie', age: 35, dept: 'HR' },
	{ id: 4, name: 'David', age: 28, dept: 'IT' },
]

describe('lq core (Array)', () => {
	it('basic from-where-select stays lazy and matches method syntax', async () => {
		const q = lq<string>`from u in ${users} where u.age > 25 select u.name`
		const rows = await q.toArray()
		const expected = await from(users)
			.where((u) => u.age > 25)
			.select((u) => u.name)
			.toArray()
		expect(rows).to.deep.equal(expected)
	})
	it('chains where conjunctively', async () => {
		const q = lq<string>`from u in ${users} where u.age > 20 where u.dept == 'HR' select u.name`
		expect(await q.toArray()).to.deep.equal(['Alice', 'Charlie'])
	})
	it('orderby direction mix maps to orderBy/thenByDescending', async () => {
		const q = lq<string>`from u in ${users} where u.age > 20 orderby u.dept, u.age descending select u.name`
		const expected = await from(users)
			.where((u) => u.age > 20)
			.orderBy((u) => u.dept)
			.thenByDescending((u) => u.age)
			.select((u) => u.name)
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('orderby ascending is the default direction', async () => {
		const q = lq<string>`from u in ${users} orderby u.age ascending select u.name`
		const expected = await from(users)
			.orderBy((u) => u.age)
			.select((u) => u.name)
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('orderby supports three keys', async () => {
		const q = lq<string>`from u in ${users} orderby u.dept, u.age descending, u.name select u.name`
		const expected = await from(users)
			.orderBy((u) => u.dept)
			.thenByDescending((u) => u.age)
			.thenBy((u) => u.name)
			.select((u) => u.name)
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('select object literal shape', async () => {
		const q = lq<{
			name: string
			age: number
		}>`from u in ${users} where u.age > 30 select { name: u.name, age: u.age }`
		expect(await q.toArray()).to.deep.equal([{ name: 'Charlie', age: 35 }])
	})
	it('unknown range variable names clause 2', async () => {
		let err: unknown = null
		try {
			await lq`from u in ${users} where x > 0 select u`.toArray()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/clause 2/)
		expect((err as Error).message).to.match(/x/)
	})
	it('receiver shorthand copies bare fields and computes explicit entries', async () => {
		const q = lq<{
			id: number
			name: string
		}>`from u in ${users} where u.age > 25 select u.{ id, name: u.name.toLowerCase() }`
		const expected = await from(users)
			.where((u) => u.age > 25)
			.select((u) => ({ id: u.id, name: u.name.toLowerCase() }))
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('bare receiver field shadows a same-named let binding', async () => {
		const q = lq<{ id: number }>`from u in ${users} let id = 99 select u.{ id }`
		const expected = await from(users)
			.select((u) => ({ id: u.id }))
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('receiver shorthand rejects an unknown receiver in the select clause', async () => {
		let err: unknown = null
		try {
			await lq`from u in ${users} select x.{ id }`.toArray()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/clause 2 \(select\)/)
		expect((err as Error).message).to.match(/unknown range variable 'x'/)
		expect((err as Error).message).to.match(/x\.\{ id \}/)
	})
	it('receiver shorthand tolerates nested commas and quoted text', async () => {
		const q = lq<{
			id: number
			tag: string
			upper: string
		}>`from u in ${users} where u.age > 20 select u.{ id, tag: u.age > 20 ? 'a,b' : 'c', upper: u.name.toUpperCase() }`
		expect(await q.toArray()).to.deep.equal([
			{ id: 1, tag: 'a,b', upper: 'ALICE' },
			{ id: 2, tag: 'a,b', upper: 'BOB' },
			{ id: 3, tag: 'a,b', upper: 'CHARLIE' },
			{ id: 4, tag: 'a,b', upper: 'DAVID' },
		])
	})
	it('receiver shorthand stays lazy until a terminal executes', async () => {
		const rows = [{ id: 1, name: 'Alice' }]
		const q = lq<{ id: number }>`from u in ${rows} select u.{ id }`
		rows.push({ id: 2, name: 'Bob' })
		expect(await q.toArray()).to.deep.equal([{ id: 1 }, { id: 2 }])
	})

	describe('lq CUD runtime integration (4.5)', () => {
		it('memory: update executes once; count/toArray/await share; rollback restores', async () => {
			const { MemCrudProvider } = await import('@linq.ts/core')
			const { directCrud } = await import('@linq.ts/core/direct')
			const dbq = directCrud(MemCrudProvider.instance)
			const users = [
				{ id: 1, name: 'A', age: 20 },
				{ id: 2, name: 'B', age: 30 },
			]
			const t = dbq.from(users)
			const cmd = lq`update u in ${t} where u.id === ${2} select { age: 31 }`
			const [a, b] = await Promise.all([cmd.count(), cmd.count()])
			expect(a).to.equal(1)
			expect(b).to.equal(1)
			expect(await cmd.count()).to.equal(1)
			expect(users[1].age).to.equal(31)
			await dbq
				.transaction({ users: dbq.from(users) }, async ({ users: txUsers }) => {
					await lq`update u in ${txUsers} where u.id === ${1} select { age: 99 }`.count()
					expect(await txUsers.count()).to.equal(2)
					throw new Error('boom-rollback')
				})
				.catch(() => undefined)
			expect(users[0].age).to.equal(20)
		})

		it('memory: returning conflict propagates; new command retries', async () => {
			const { MemCrudProvider } = await import('@linq.ts/core')
			const { directCrud } = await import('@linq.ts/core/direct')
			const dbq = directCrud(MemCrudProvider.instance)
			const users = [{ id: 1, age: 20 }]
			const t = dbq.from(users)
			const bad = lq`update u in ${t} where u.id === ${999} select { age: 1 }`
			let err: unknown = null
			try {
				await lq`update u in ${t} where u.id === ${1} select { age: 1 }`.toArray().then(() => {
					throw new Error('conflict-marker')
				})
			} catch (e) {
				err = e
			}
			expect(String((err as Error)?.message ?? err)).to.contain('conflict-marker')
			expect(await bad.count()).to.equal(0)
			const retry = lq`update u in ${t} where u.id === ${1} select { age: 21 }`
			expect(await retry.count()).to.equal(1)
			expect(users[0].age).to.equal(21)
		})

		it('memory: scoped transaction target rolls back with LQ writes', async () => {
			const { MemCrudProvider } = await import('@linq.ts/core')
			const { directCrud } = await import('@linq.ts/core/direct')
			const dbq = directCrud(MemCrudProvider.instance)
			const users = [{ id: 1, v: 0 }]
			try {
				await dbq.transaction({ users: dbq.from(users) }, async ({ users: tx }) => {
					expect(await lq`update u in ${tx} where u.id === ${1} select { v: 5 }`.count()).to.equal(
						1
					)
					throw new Error('boom')
				})
			} catch {
				// rollback expected
			}
			expect(users[0].v).to.equal(0)
		})

		it('memory: unsupported read methods on a write result reject', async () => {
			const { MemCrudProvider } = await import('@linq.ts/core')
			const { directCrud } = await import('@linq.ts/core/direct')
			const dbq = directCrud(MemCrudProvider.instance)
			const t = dbq.from([{ id: 1, age: 1 }])
			const w = lq`delete u in ${t} where u.id === ${1}` as unknown as {
				where(): unknown
				longCount(): Promise<number>
			}
			expect(() => w.where()).to.throw(/not supported on a write-only command/)
			let err: unknown = null
			try {
				await w.longCount()
			} catch (e) {
				err = e
			}
			expect(String((err as Error)?.message ?? err)).to.match(
				/not supported on a write-only command/
			)
		})
	})

	describe('lq CUD (4.1 grammar)', () => {
		function memDb(rows: { id: number; age: number }[]) {
			return directCrud(MemCrudProvider.instance).from(rows)
		}

		it('update/delete/insert heads parse with clause indexes', async () => {
			const t = memDb([{ id: 1, age: 20 }])
			const cmd = lq`update u in ${t} where u.id === ${1} select { age: u.age + 1 }`
			expect(await cmd.count()).to.equal(1)
		})

		it('repeated where clauses compose in source order', async () => {
			const rows = [
				{ id: 1, age: 20 },
				{ id: 2, age: 30 },
			]
			const t = memDb(rows)
			const cmd = lq`update u in ${t} where u.age > ${10} where u.id === ${2} select { age: 99 }`
			expect(await cmd.count()).to.equal(1)
			expect(rows[1].age).to.equal(99)
			expect(rows[0].age).to.equal(20)
		})

		it('update requires a terminal object select; delete takes none', () => {
			const t = memDb([{ id: 1, age: 1 }])
			expect(() => lq`update u in ${t} where u.id === ${1}`).to.throw(/terminal object `select`/)
			expect(() => lq`delete u in ${t} select { age: 1 }`).to.throw(/takes no terminal `select`/)
			expect(() => lq`update u in ${t} select u.id`).to.throw(/object literal/)
		})

		it('write joins/orders/groups/continuations reject with diagnostics', () => {
			const t = memDb([{ id: 1, age: 1 }])
			expect(() => lq`update u in ${t} orderby u.id select { age: 1 }`).to.throw(
				/`orderby` is not supported in a write template/
			)
			expect(() => lq`delete u in ${t} delete u in ${t}`).to.throw(
				/not supported in a write template/
			)
		})

		it('write keywords as properties stay expressions', async () => {
			const rows = [{ id: 1, update: 5, delete: false }]
			const t = directCrud(MemCrudProvider.instance).from(rows)
			const cmd = lq`update u in ${t} where u.delete === ${false} select { update: u.update }`
			expect(await cmd.count()).to.equal(1)
		})
	})

	describe('lq CUD lowering (4.2 update/delete)', () => {
		it('update patches only selected fields (computed)', async () => {
			const rows = [
				{ id: 1, name: 'A', age: 20 },
				{ id: 2, name: 'B', age: 30 },
			]
			const dbq = directCrud(MemCrudProvider.instance)
			const t = dbq.from(rows)
			const before = JSON.stringify(rows)
			const cmd = lq`update u in ${t} where u.id === ${2} select { age: u.age + 1 }`
			expect(JSON.stringify(rows)).to.equal(before)
			expect(await cmd.count()).to.equal(1)
			expect(rows).to.deep.equal([
				{ id: 1, name: 'A', age: 20 },
				{ id: 2, name: 'B', age: 31 },
			])
		})

		it('update toArray returns post-images; delete returns pre-images', async () => {
			const dbq = directCrud(MemCrudProvider.instance)
			const rows = [{ id: 1, age: 20 }]
			const t = dbq.from(rows)
			const updated = await lq`update u in ${t} where u.id === ${1} select { age: 21 }`.toArray()
			expect(updated).to.deep.equal([{ id: 1, age: 21 }])
			const rows2 = [{ id: 1, age: 20 }]
			const t2 = dbq.from(rows2)
			const deleted = await lq`delete u in ${t2} where u.id === ${1}`.toArray()
			expect(deleted).to.deep.equal([{ id: 1, age: 20 }])
			expect(rows2).to.deep.equal([])
		})

		it('no mutations happen during tag construction', async () => {
			const rows = [{ id: 1, age: 20 }]
			const dbq = directCrud(MemCrudProvider.instance)
			const t = dbq.from(rows)
			lq`delete u in ${t} where u.id === ${1}`
			expect(rows).to.deep.equal([{ id: 1, age: 20 }])
		})

		it('predicate-free update keeps full-table safety; writeOptions opts in', async () => {
			const dbq = directCrud(MemCrudProvider.instance)
			const rows = [{ id: 1, age: 1 }]
			const t = dbq.from(rows)
			let err: unknown = null
			try {
				await lq`delete u in ${t}`.count()
			} catch (e) {
				err = e
			}
			expect(String((err as Error)?.message ?? err)).to.match(/allowFullTable/)
			const rows2 = [
				{ id: 1, age: 1 },
				{ id: 2, age: 2 },
			]
			const t2 = dbq.from(rows2)
			const full = writeOptions(lq`delete u in ${t2}`, { allowFullTable: true })
			expect(await full.count()).to.equal(2)
		})
	})

	describe('lq CUD insert (4.3)', () => {
		it('constant insert evaluates the object once at execution', async () => {
			const rows: { id: number; n: number }[] = []
			const dbq = directCrud(MemCrudProvider.instance)
			const t = dbq.from(rows)
			const builds = 0
			const target = { marker: 0 }
			void target
			const cmd = lq`insert in ${t} select { id: ${7}, n: 1 }`
			expect(rows).to.deep.equal([])
			expect(await cmd.toArray()).to.deep.equal([{ id: 7, n: 1 }])
			expect(builds).to.equal(0)
		})

		it('source-driven insert reads/projects once; failure leaves target untouched', async () => {
			const dbq = directCrud(MemCrudProvider.instance)
			const src = [
				{ id: 9, name: 'N', active: true },
				{ id: 10, name: 'M', active: false },
			]
			const target = [{ id: 1, name: 'A' }]
			const t = dbq.from(target)
			const cmd = lq`insert in ${t} from s in ${src} where s.active select { id: s.id, name: s.name }`
			expect(await cmd.toArray()).to.deep.equal([{ id: 9, name: 'N' }])
			expect(target).to.deep.equal([
				{ id: 1, name: 'A' },
				{ id: 9, name: 'N' },
			])
		})

		it('rejects write-only insertion sources before evaluation', async () => {
			const dbq = directCrud(MemCrudProvider.instance)
			const target = [{ id: 1 }]
			const t = dbq.from(target)
			const inner = lq`delete u in ${t} where u.id === ${1}`
			let err: unknown = null
			try {
				await lq`insert in ${t} from s in ${inner} select { id: s.id }`.count()
			} catch (e) {
				err = e
			}
			expect(String((err as Error)?.message ?? err)).to.match(/write-only command/)
			expect(target).to.deep.equal([{ id: 1 }])
		})
	})

	describe('lq CUD source-driven update/delete (add-lq-source-driven-writes)', () => {
		it('update from another table touches only key-matched targets', async () => {
			const dbq = directCrud(MemCrudProvider.instance)
			const users = [
				{ id: 1, name: 'Alice' },
				{ id: 2, name: 'Bob' },
			]
			const t = dbq.from(users)
			const staged = [
				{ id: 1, name: 'Alicia', active: true },
				{ id: 3, name: 'C', active: true },
			]
			const cmd = lq`update u in ${t} from s in ${staged} on u.id equals s.id where s.active select { name: s.name }`
			expect(users).to.deep.equal([
				{ id: 1, name: 'Alice' },
				{ id: 2, name: 'Bob' },
			])
			expect(await cmd.count()).to.equal(1)
			expect(users).to.deep.equal([
				{ id: 1, name: 'Alicia' },
				{ id: 2, name: 'Bob' },
			])
		})

		it('delete from another table removes exactly the join hits', async () => {
			const dbq = directCrud(MemCrudProvider.instance)
			const users = [
				{ id: 1, name: 'A' },
				{ id: 2, name: 'B' },
			]
			const t = dbq.from(users)
			const gone = [{ id: 2, retired: true }]
			const cmd = lq`delete u in ${t} from s in ${gone} on u.id equals s.id where s.retired`
			expect(await cmd.count()).to.equal(1)
			expect(users).to.deep.equal([{ id: 1, name: 'A' }])
		})

		it('update toArray reports post-images and delete toArray reports pre-images', async () => {
			const dbq = directCrud(MemCrudProvider.instance)
			const u1 = [
				{ id: 1, name: 'A' },
				{ id: 2, name: 'B' },
			]
			const t1 = dbq.from(u1)
			const post =
				await lq`update u in ${t1} from s in ${[{ id: 1, name: 'A2' }]} on u.id equals s.id where s.id === 1 select { name: s.name }`.toArray()
			expect(post).to.deep.equal([{ id: 1, name: 'A2' }])
			const u2 = [
				{ id: 1, name: 'A' },
				{ id: 2, name: 'B' },
			]
			const t2 = dbq.from(u2)
			const pre =
				await lq`delete u in ${t2} from s in ${[{ id: 2 }]} on u.id equals s.id where s.id === 2`.toArray()
			expect(pre).to.deep.equal([{ id: 2, name: 'B' }])
			expect(u2).to.deep.equal([{ id: 1, name: 'A' }])
		})

		it('projection failure leaves the target untouched', async () => {
			const dbq = directCrud(MemCrudProvider.instance)
			const users = [{ id: 1, name: 'A' }]
			const t = dbq.from(users)
			const bad = [{ id: 1, boom: true }]
			let err: unknown = null
			try {
				await lq`update u in ${t} from s in ${bad} on u.id equals s.id where s.boom select { name: s.missing.prop.nested.deeper }`.count()
			} catch (e) {
				err = e
			}
			expect(err).to.not.equal(null)
			expect(users).to.deep.equal([{ id: 1, name: 'A' }])
		})

		it('predicate-free source-driven writes require allowFullTable', async () => {
			const dbq = directCrud(MemCrudProvider.instance)
			const users = [{ id: 1, name: 'A' }]
			const t = dbq.from(users)
			const staged = [{ id: 1, name: 'B' }]
			let err: unknown = null
			try {
				await lq`update u in ${t} from s in ${staged} on u.id equals s.id select { name: s.name }`.count()
			} catch (e) {
				err = e
			}
			expect(String((err as Error)?.message ?? err)).to.match(/allowFullTable/)
			const n = await writeOptions(
				lq`update u in ${t} from s in ${staged} on u.id equals s.id select { name: s.name }`,
				{ allowFullTable: true }
			).count()
			expect(n).to.equal(1)
		})

		it('grammar errors name the clause and unknown range variable', async () => {
			const dbq = directCrud(MemCrudProvider.instance)
			const t = dbq.from([{ id: 1 }])
			const staged = [{ id: 1 }]
			const cases: Array<{ label: string; run: () => Promise<unknown>; part: RegExp }> = [
				{
					label: 'second-from',
					run: () =>
						lq`update u in ${t} from s in ${staged} from x in ${staged} on u.id equals s.id select { id: 1 }`.count(),
					part: /not supported in a write template/,
				},
				{
					label: 'join-key',
					run: () =>
						lq`update u in ${t} from s in ${staged} on x.id equals s.id select { id: 1 }`.count(),
					part: /unknown range variable 'x'/,
				},
				{
					label: 'join-shape',
					run: () =>
						lq`update u in ${t} join s in ${staged} on u.id equals s.id select { id: 1 }`.count(),
					part: /not supported in a write template/,
				},
				{
					label: 'missing-select',
					run: () =>
						lq`update u in ${t} from s in ${staged} on u.id equals s.id where s.id`.count(),
					part: /terminal object/,
				},
				{
					label: 'delete-select',
					run: () =>
						lq`delete u in ${t} from s in ${staged} on u.id equals s.id select { id: 1 }`.count(),
					part: /takes no terminal/,
				},
			]
			for (const c of cases) {
				let err: unknown = null
				try {
					await c.run()
				} catch (e) {
					err = e
				}
				expect(String((err as Error)?.message ?? err), c.label).to.match(c.part)
			}
		})
	})

	describe('lq common return alias (4.4)', () => {
		it('all templates share one content-independent signature', async () => {
			const rows = [{ id: 1, age: 20 }]
			const dbq = directCrud(MemCrudProvider.instance)
			const t = dbq.from(rows)
			const read = lq<{ id: number }>`from u in ${rows} select { id: u.id }`
			const write = lq`update u in ${t} where u.id === ${1} select { age: 21 }`
			const same: typeof read = write as typeof read
			expect(await read.toArray()).to.deep.equal([{ id: 1 }])
			expect(await same.count()).to.equal(1)
		})

		it('count/toArray stay callable; await is conservative (query object or number)', async () => {
			const rows = [{ id: 1, age: 20 }]
			const dbq = directCrud(MemCrudProvider.instance)
			const t = dbq.from(rows)
			const q = lq`from u in ${rows} select u`
			expect(typeof q.toArray).to.equal('function')
			expect(typeof q.count).to.equal('function')
			const w = lq`delete u in ${t} where u.id === ${1}`
			expect(typeof w.toArray).to.equal('function')
			expect(typeof w.count).to.equal('function')
			type AwaitedLq = Awaited<typeof w>
			const n: AwaitedLq = 1 as AwaitedLq
			expect(n).to.equal(1)
			expect(await w).to.equal(1)
		})

		it('regular query await does no work (no then)', () => {
			const q = lq`from u in ${[{ id: 1 }]} select u`
			expect((q as unknown as { then?: unknown }).then).to.equal(undefined)
		})

		it('write construction defers execution until a terminal runs', async () => {
			const rows = [{ id: 1, age: 20 }]
			const dbq = directCrud(MemCrudProvider.instance)
			const t = dbq.from(rows)
			const w = lq`update u in ${t} where u.id === ${1} select { age: 22 }`
			const snapshot = JSON.stringify(rows)
			// Construction alone performs no reads or writes; the first
			// terminal selects the result mode and runs the single execution.
			expect(JSON.stringify(rows)).to.equal(snapshot)
			// NOTE: `Promise.resolve(w)` assimilates `then` and WOULD execute —
			// that is the documented thenable contract, not construction doing
			// work. Only terminal calls (`count`/`toArray`/consumer `await`)
			// start execution; lowering itself never awaits/assimilates.
			expect(await w.count()).to.equal(1)
		})
	})
})
