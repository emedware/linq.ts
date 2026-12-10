import { from, mem } from '@linq.ts/core'
import '@linq.ts/core/mem-delete'
import '@linq.ts/core/mem-insert'
import '@linq.ts/core/mem-merge'
import '@linq.ts/core/mem-transaction'
import '@linq.ts/core/mem-update'
import { expect } from 'chai'
import lq from '../src/index'
import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-join'

const customers = [
	{ id: 1, name: 'Ann', orders: [{ total: 10 }, { total: 20 }] },
	{ id: 2, name: 'Bob', orders: [{ total: 5 }] },
]
const users = [
	{ id: 1, name: 'Alice', age: 25, deptId: 1 },
	{ id: 2, name: 'Bob', age: 30, deptId: 2 },
	{ id: 3, name: 'NoDept', age: 40, deptId: 99 },
]
const depts = [
	{ id: 1, name: 'HR' },
	{ id: 2, name: 'IT' },
]

describe('lq comprehension (Array)', () => {
	it('let inline expansion', async () => {
		const q = lq<number>`from u in ${users} let a = u.age + 1 where a > 26 select a`
		expect(await q.toArray()).to.deep.equal([31, 41])
	})
	it('second-from selectMany over member', async () => {
		const q = lq<number>`from c in ${customers} from o in c.orders select o.total`
		const expected = await from(customers)
			.selectMany((c) => c.orders)
			.select((o) => o.total)
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('multi-from keeps both range variables visible (transparent identifiers)', async () => {
		const q = lq<{
			c: string
			t: number
		}>`from c in ${customers} from o in c.orders select { c: c.name, t: o.total }`
		const expected = await from(customers)
			.selectMany((c) => c.orders.map((o) => ({ c: c.name, t: o.total })))
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('second from shadowing the outer variable is rejected', async () => {
		let err: unknown = null
		try {
			await lq`from c in ${customers} from c in c.orders select c`.toArray()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/shadows a range variable/)
	})
	it('third from chains selectMany over members', async () => {
		const q = lq<number>`from c in ${customers} from o in c.orders from t in o.items select t`
		const items = [
			{ id: 1, name: 'Ann', orders: [{ items: [10, 20] }] },
			{ id: 2, name: 'Bob', orders: [{ items: [5] }] },
		]
		const expected = await from(items)
			.selectMany((c) => c.orders)
			.selectMany((o) => o.items)
			.select((t) => t)
			.toArray()
		expect(
			await lq<number>`from c in ${items} from o in c.orders from t in o.items select t`.toArray()
		).to.deep.equal(expected)
		void q
	})
	it('let in join keys works via inline expansion', async () => {
		const q = lq<{
			n: string
			d: string
		}>`from u in ${users} let k = u.deptId join d in ${depts} on k equals d.id select { n: u.name, d: d.name }`
		const expected = await from(users)
			.join(
				depts,
				(u) => u.deptId,
				(d) => d.id,
				(o, i) => ({ n: o.name, d: i?.name })
			)
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('let in group keys works via inline expansion', async () => {
		const q = lq<{
			k: number
			n: number
		}>`from u in ${users} let k = u.age group u by k into g select { k: g.key, n: g.count() }`
		const expected = await from(users)
			.groupBy(
				(u) => u.age,
				(key, entries) => ({ k: key, n: entries.count() })
			)
			.toArray()
		const sort = (rows: unknown[]) =>
			[...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
		expect(sort(await q.toArray())).to.deep.equal(sort(expected))
	})
	it('subqueries in expressions are an explicit non-goal', async () => {
		let err: unknown = null
		try {
			await lq`from u in ${users} where u.age > from x in ${users} select x`.toArray()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/subqueries.*are not supported/)
	})
	it('select before group is an explicit non-goal', async () => {
		let err: unknown = null
		try {
			await lq`from u in ${users} select u.age group u by u.age`.toArray()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/`select` before `group` is not supported/)
	})
	it('chained joins over two prior variables are an explicit non-goal', async () => {
		let err: unknown = null
		try {
			await lq`from u in ${users} join a in ${users} on u.deptId equals a.deptId join b in ${users} on u.deptId equals b.deptId select u`.toArray()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/chained `join`/)
	})
	it('post-join orderby is an explicit non-goal', async () => {
		let err: unknown = null
		try {
			await lq`from u in ${users} join d in ${depts} on u.deptId equals d.id orderby u.age select u`.toArray()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/`orderby` between `join`/)
	})
	it('inner join matches method syntax', async () => {
		const q = lq<string>`from u in ${users} join d in ${depts} on u.deptId equals d.id select d.name`
		const expected = await from(users)
			.join(
				depts,
				(u) => u.deptId,
				(d) => d.id,
				(_o, i) => i?.name
			)
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('terminal group without select or into is rejected', async () => {
		let err: unknown = null
		try {
			await lq`from u in ${users} group u by u.deptId`.toArray()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/terminal `group.*no `select`\/`into`/)
	})
	it('groupJoin form', async () => {
		const q = lq<{
			name: string
			n: number
		}>`from u in ${users} join d in ${depts} on u.deptId equals d.id into g select { name: u.name, n: g.count() }`
		const expected = await from(users)
			.groupJoin(
				depts,
				(u) => u.deptId,
				(d) => d.id,
				(o, g) => ({
					name: (o as unknown as { name: string }).name,
					n: (g as unknown as { count(): number }).count(),
				})
			)
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('group by into continuation', async () => {
		const q = lq<{
			dept: number
			n: number
		}>`from u in ${users} group u by u.deptId into g select { dept: g.key, n: g.count() }`
		const expected = await from(users)
			.groupBy(
				(u) => u.deptId,
				(key, entries) => ({ dept: key, n: entries.count() })
			)
			.toArray()
		const sort = (rows: unknown[]) =>
			[...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
		expect(sort(await q.toArray())).to.deep.equal(sort(expected))
	})
	it('left join via DefaultIfEmpty', async () => {
		const q = lq<{
			name: string
			dept: string | null
		}>`from u in ${users} join d in ${depts} on u.deptId equals d.id into g from d in g.DefaultIfEmpty() select { name: u.name, dept: d?.name ?? null }`
		const rows = (await q.toArray()) as { name: string; dept: string | null }[]
		expect(rows.find((r) => r.name === 'NoDept')).to.deep.equal({ name: 'NoDept', dept: null })
		expect(rows).to.have.length(3)
	})
	it('where between join into and select runs on the outer scope', async () => {
		const q = lq<{
			name: string
			n: number
		}>`from u in ${users} join d in ${depts} on u.deptId equals d.id into g where u.age > 25 select { name: u.name, n: g.count() }`
		const expected = await from(users)
			.where((u) => u.age > 25)
			.groupJoin(
				depts,
				(u) => u.deptId,
				(d) => d.id,
				(o, g) => ({
					name: (o as unknown as { name: string }).name,
					n: (g as unknown as { count(): number }).count(),
				})
			)
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('where between join into and select rejects group filters', async () => {
		let err: unknown = null
		try {
			await lq`from u in ${users} join d in ${depts} on u.deptId equals d.id into g where g.count() > 1 select { name: u.name }`.toArray()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/runs on the outer scope/)
	})
	it('where after select into filters the continuation', async () => {
		const q = lq<number>`from u in ${users} where u.age > 20 select u.age into a where a > 25 select a`
		const expected = await from(users)
			.where((u) => u.age > 20)
			.select((u) => u.age)
			.where((a) => a > 25)
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('orderby after group into is an explicit non-goal', async () => {
		let err: unknown = null
		try {
			await lq`from u in ${users} group u by u.deptId into g orderby g.key select g`.toArray()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/orderby.*after.*into/)
	})
	it('where after group into filters on the group key', async () => {
		const q = lq<{
			dept: number
			n: number
		}>`from u in ${users} group u by u.deptId into g where g.key > 1 select { dept: g.key, n: g.count() }`
		const expected = await from(users)
			.where((u) => u.deptId > 1)
			.groupBy(
				(u) => u.deptId,
				(key, entries) => ({ dept: key, n: entries.count() })
			)
			.toArray()
		const sort = (rows: unknown[]) =>
			[...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
		expect(sort(await q.toArray())).to.deep.equal(sort(expected))
	})
	it('where after group into filters aggregates like select-first', async () => {
		const actual = await lq<{
			dept: number
			n: number
		}>`from u in ${users} group u by u.deptId into g where g.count() > 1 select { dept: g.key, n: g.count() }`.toArray()
		const expected = await lq<{
			dept: number
			n: number
		}>`from u in ${users} group u by u.deptId into g select { dept: g.key, n: g.count() }`
			.where((g) => g.n > 1)
			.toArray()
		expect(actual).to.deep.equal(expected)
	})
	it('join after select into re-keys on the continuation', async () => {
		const q = lq<string>`from u in ${users} select u into a join d in ${depts} on a.deptId equals d.id select d.name`
		const expected = await from(users)
			.join(
				depts,
				(u) => u.deptId,
				(d) => d.id,
				(_o, i) => i?.name
			)
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('receiver shorthand copies one side and computes from the other in a join', async () => {
		const q = lq<{
			id: number
			department: string
		}>`from u in ${users} join d in ${depts} on u.deptId equals d.id select u.{ id, department: d.name }`
		const expected = await from(users)
			.join(
				depts,
				(u) => u.deptId,
				(d) => d.id,
				(o, i) => ({ id: o.id, department: i?.name })
			)
			.toArray()
		expect(await q.toArray()).to.deep.equal(expected)
	})
	it('duplicate output names fail in both object forms, quoted or not', async () => {
		// NOTE: the tag validates eagerly (provider execution stays lazy), so
		// each template is built inside its thunk; `.toArray()` never runs.
		const cases: Array<[string, () => unknown]> = [
			['copy/copy', () => lq`from u in ${users} select u.{ id, id: u.id }`],
			['copy/explicit', () => lq`from u in ${users} select u.{ name, name: u.name.toLowerCase() }`],
			[
				'explicit/explicit',
				() => lq`from u in ${users} select { name: u.name, name: u.name.toLowerCase() }`,
			],
			[
				'equivalent quoted keys',
				() => lq`from u in ${users} select { name: u.name, 'name': u.name }`,
			],
		]
		for (const [label, build] of cases) {
			let err: unknown = null
			try {
				build()
			} catch (e) {
				err = e
			}
			expect((err as Error)?.message ?? `${label}: no error`, label).to.match(
				/duplicate output field '(name|id)'/
			)
			expect((err as Error).message, label).to.match(/clause 2 \(select\)/)
			// The diagnostic points at the original select text.
			expect((err as Error).message, label).to.match(/`((u\.\{)|(\{))/)
		}
	})
	it('scalar insert into a Set<number> appends evens', async () => {
		const source = new Set([{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }])
		const target = new Set<number>()
		const targets = mem.from(target as never) as never
		const n =
			await lq`insert in ${targets} from e in ${source} where e.n % 2 === 0 select e.n`.count()
		expect(n).to.equal(2)
		expect([...target]).to.deep.equal([2, 4])
	})
	it('scalar rows into an object table reject at execution', async () => {
		const target = new Set<{ n: number }>([{ n: 1 }])
		const targets = mem.from(target as never) as never
		let err: unknown = null
		try {
			await lq`insert in ${targets} from e in ${new Set([2])} select e`.count()
		} catch (e) {
			err = e
		}
		expect((err as Error)?.message ?? 'no error').to.match(/scalar rows into an object table/)
	})
})
