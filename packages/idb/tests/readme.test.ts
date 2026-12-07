import './setup'
import { expect } from 'chai'
import { IndexedDbStore } from '../src/index'

interface SnippetUser {
	id: number
	name: string
	age: number
}

describe('idb: README snippet', () => {
	it('documented import snippet typechecks and runs', async () => {
		const provider = new IndexedDbStore({
			dbName: `readme-${Date.now()}`,
			version: 1,
			stores: { users: { keyPath: 'id', indexes: [{ name: 'by-age', keyPath: 'age' }] } },
		})
		const target = provider.store<SnippetUser>('users')
		await provider.execute(target, { kind: 'insert', rows: [{ id: 1, name: 'Ada', age: 36 }] })
		const rows = await provider
			.from<SnippetUser>('users')
			.where((u) => u.age > 25)
			.orderBy((u) => u.age)
			.select((u) => ({ name: u.name }))
			.toArray()
		expect(rows).to.deep.equal([{ name: 'Ada' }])
	})
})
