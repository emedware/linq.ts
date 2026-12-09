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
})
