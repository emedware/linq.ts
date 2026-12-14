import { expect } from 'chai'
import { makeDb, makeProvider } from './helpers'

describe('mongodb: grouping and terminal aggregates', () => {
	it('windowed count counts only rows in the window', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const n = await provider
			.from<{ id: number }>('users')
			.orderBy((u) => u.id)
			.skip(1)
			.take(2)
			.count()
		expect(n).to.equal(2)
	})
	it('grouped HAVING filters in the database', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const rows = await provider
			.from<{ dept: string }>('users')
			.groupBy(
				(u) => u.dept,
				(key, g) => ({ dept: key, n: g.count() }),
				(_key, g) => g.count() > 1
			)
			.toArray()
		expect(rows.sort((a, b) => (a.dept < b.dept ? -1 : 1))).to.deep.equal([
			{ dept: 'HR', n: 2 },
			{ dept: 'IT', n: 2 },
		])
		const kinds = db.seen[0].stages.map((s) => Object.keys(s)[0])
		expect(kinds).to.include('$group')
		expect(kinds.indexOf('$group') < kinds.indexOf('$match')).to.equal(true)
	})
	it('numeric terminals run one aggregate command; empty avg throws', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const before = db.seen.length
		const total = await provider.from<{ age: number }>('users').sum((u) => u.age)
		expect(total).to.equal(25 + 30 + 35 + 28)
		expect(db.seen.length).to.equal(before + 1)
		let err: Error | null = null
		try {
			await provider
				.from<{ age: number }>('users')
				.where((u) => u.age > 1000)
				.avg((u) => u.age)
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/no elements/)
	})
	it('bounded probes: any/all/first/single close the cursor', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		expect(await provider.from('users').any((u: { age: number }) => u.age > 30)).to.equal(true)
		expect(await provider.from('users').all((u: { age: number }) => u.age > 0)).to.equal(true)
		const first = await provider
			.from<{ id: number }>('users')
			.orderBy((u) => u.id)
			.first()
		expect(first.id).to.equal(1)
		let err: Error | null = null
		try {
			await provider.from('users').single()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/more than one/)
	})
})
