import './setup'
import { from as fromMem } from '@linq.ts/core/provide'
import { expect } from 'chai'
import { makeProvider, SEED, seed, type User } from './helpers'

describe('explicit-bind: idb scope threading (2.3)', () => {
	it('bind + where returns the frozen rows and matches mem', async () => {
		const provider = makeProvider()
		await seed(provider)
		let k = 28
		const w = provider.from<User>('users').bind({ k })
		const q = w.where((u) => u.age > k)
		k = 100
		expect(await q.toArray()).to.have.length(2)
		const mem = fromMem(SEED).bind({ k: 28 })
		expect(await q.toArray()).to.deep.equal(await mem.where((u) => u.age > 28).toArray())
	})

	it('bind + select projects with the frozen value', async () => {
		const provider = makeProvider()
		await seed(provider)
		const m = 1
		const rows = await provider
			.from<User>('users')
			.bind({ m })
			.where((u) => u.age > 20)
			.select((u) => ({ name: u.name, age: u.age + m }))
			.toArray()
		expect(rows.find((r) => r.name === 'Alice')).to.deep.equal({ name: 'Alice', age: 26 })
	})

	it('bound-array includes filters with the snapshot (IDB residual)', async () => {
		const provider = makeProvider()
		await seed(provider)
		const ids: number[] = [25, 35]
		const q = provider
			.from<User>('users')
			.bind({ ids })
			.where((u) => ids.includes(u.age))
		ids.push(30)
		const rows = await q.toArray()
		expect(rows.map((r) => r.age).sort()).to.deep.equal([25, 35])
		const originalIds = [25, 35]
		const mem = fromMem(SEED).bind({ originalIds })
		expect(rows.map((r) => r.age).sort()).to.deep.equal(
			(await mem.where((u) => originalIds.includes(u.age)).toArray()).map((r) => r.age).sort()
		)
	})

	it('bound-Set has filters with the snapshot (IDB residual)', async () => {
		const provider = makeProvider()
		await seed(provider)
		const sids: Set<string> = new Set(['HR'])
		const q = provider
			.from<User>('users')
			.bind({ sids })
			.where((u) => sids.has(u.department))
		sids.add('IT')
		expect((await q.toArray()).map((r) => r.name).sort()).to.deep.equal(['Alice', 'Charlie'])
	})
	it('filters and projects inline collection membership without bindings', async () => {
		const provider = makeProvider()
		await seed(provider)
		const rows = await provider
			.from<User>('users')
			.where((u) => ![25].includes(u.age))
			.select((u) => ({ age: u.age, hit: [30, 40].includes(u.age) }))
			.toArray()
		expect(rows.length).to.be.greaterThan(0)
		expect(rows.every((u) => u.age !== 25 && u.hit === [30, 40].includes(u.age))).to.equal(true)
	})
})
