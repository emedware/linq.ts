import './setup'
import '@linq.ts/core/mem-group'
import { from as fromMem } from '@linq.ts/core/provide'
import { expect } from 'chai'
import { makeProvider, SEED, seed, type User } from './helpers'

describe('idb: cross-provider parity fixture', () => {
	it('shared seed matches from/mem across operators', async () => {
		const provider = makeProvider()
		await seed(provider)
		const mem = fromMem(SEED)
		const cases: [string, (q: { toArray(): Promise<unknown[]> }) => Promise<unknown>][] = []
		void cases
		expect(
			await provider
				.from<User>('users')
				.where((u) => u.age >= 28)
				.orderBy((u) => u.age)
				.select((u) => u.name)
				.toArray()
		).to.deep.equal(
			await mem
				.where((u) => u.age >= 28)
				.orderBy((u) => u.age)
				.select((u) => u.name)
				.toArray()
		)
		expect(
			await provider
				.from<User>('users')
				.groupBy(
					(u) => u.department,
					(k, g) => ({ k, n: g.count() })
				)
				.toArray()
		).to.deep.equal(
			await mem
				.groupBy(
					(u) => u.department,
					(k, g) => ({ k, n: g.count() })
				)
				.toArray()
		)
	})
})
