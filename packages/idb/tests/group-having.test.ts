import './setup'
import { expect } from 'chai'
import lq from '../../lq/src/index'
import '@linq.ts/core/mem-group'
import { makeProvider, seed, type User } from './helpers'

describe('IDB HAVING', () => {
	it('filters groups client-side through method and LQ surfaces', async () => {
		const provider = makeProvider()
		await seed(provider)
		const users = provider.from<User>('users')
		const expected = [{ dept: 'HR', n: 2 }]
		expect(
			await users
				.groupBy(
					(u) => u.department,
					(key, entries) => ({ dept: key, n: entries.count() }),
					(key, entries) => key === 'HR' && entries.count() > 1
				)
				.toArray()
		).to.deep.equal(expected)
		expect(
			await lq`from u in ${users} group u by u.department into g where g.key === 'HR' && g.count() > 1 select { dept: g.key, n: g.count() }`.toArray()
		).to.deep.equal(expected)
	})
})
