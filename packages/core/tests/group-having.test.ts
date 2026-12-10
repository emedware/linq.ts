import '../src/mem-group'
import { expect } from 'chai'
import { from } from '../src'
import { from as fromSync } from '../src/sync'

const rows = [{ dept: 1 }, { dept: 1 }, { dept: 2 }]

describe('groupBy HAVING', () => {
	it('filters async and sync groups before projection with stable results', async () => {
		const build = () =>
			from(rows).groupBy(
				(u) => u.dept,
				(key, entries) => ({ dept: key, n: entries.count() }),
				(_key, entries) => entries.count() > 1
			)
		const expected = [{ dept: 1, n: 2 }]
		const query = build()
		expect(await query.toArray()).to.deep.equal(expected)
		expect(await query.toArray()).to.deep.equal(expected)
		expect(JSON.stringify(await build().toArray())).to.equal(JSON.stringify(expected))
		expect(
			fromSync(rows)
				.groupBy(
					(u) => u.dept,
					(key, entries) => ({ dept: key, n: entries.count() }),
					(key, entries) => key === 1 && entries.count() > 1
				)
				.toArray()
		).to.deep.equal(expected)
	})
})
