import { expect } from 'chai'
import { makeDb, makeProvider } from './helpers'

describe('mongodb: projection sort window', () => {
	it('filter-after-window: select after ordered paging keeps the window', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const rows = await provider
			.from<{ id: number; name: string; age: number }>('users')
			.orderBy((u) => u.age)
			.skip(1)
			.take(2)
			.select((u) => ({ label: u.name }))
			.toArray()
		expect(rows).to.deep.equal([{ label: 'David' }, { label: 'Bob' }])
		const seen = db.seen[0]
		const kinds = seen.stages.map((s) => Object.keys(s)[0])
		expect(kinds.indexOf('$sort') < kinds.indexOf('$skip')).to.equal(true)
		expect(kinds.indexOf('$skip') < kinds.indexOf('$limit')).to.equal(true)
		expect(kinds.indexOf('$limit') < kinds.indexOf('$project')).to.equal(true)
	})
	it('scalar projection yields unwrapped values; _id omitted unless selected', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const names = await provider
			.from<{ name: string }>('users')
			.orderBy((u) => u.name)
			.select((u) => u.name)
			.toArray()
		expect(names).to.deep.equal(['Alice', 'Bob', 'Charlie', 'David'])
		const proj = db.seen[0].stages.find((s) => '$project' in s) as {
			$project: Record<string, unknown>
		}
		expect(proj.$project._id).to.equal(0)
	})
	it('null ordering is null-first ascending (documented)', async () => {
		const db = makeDb([
			{ id: 1, name: 'A', age: 20, dept: 'HR' },
			{ id: 2, name: 'B', age: 21, dept: 'IT', nickname: 'x' },
		])
		const provider = makeProvider(db)
		const rows = await provider
			.from<{ id: number; nickname?: string | null }>('users')
			.orderBy((u) => u.nickname)
			.select((u) => u.id)
			.toArray()
		expect(rows[0]).to.equal(1)
	})
})
