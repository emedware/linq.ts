import '@linq.ts/core/mem-order'
import { from as fromArray } from '@linq.ts/core'
import { expect } from 'chai'
import { arrayUsers } from './parity-fixture'
import { clearQueries, executedQueries, provider, type User } from './provider'

describe('query-language-parity: element accessors', () => {
	beforeEach(() => {
		clearQueries()
	})
	it('first(pred) matches Array with LIMIT 1 in one statement', async () => {
		const remote = await provider
			.from<User>('users')
			.orderBy((u) => u.age)
			.first((u) => u.age > 28)
		const local = await fromArray(arrayUsers)
			.orderBy((u) => u.age)
			.first((u) => u.age > 28)
		expect(remote).to.deep.equal(local)
		expect(remote.name).to.equal('Bob')
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql.toLowerCase()).to.contain('limit')
	})
	it('empty first throws; firstOrDefault returns fallback on both', async () => {
		let err: unknown = null
		try {
			await provider
				.from<User>('users')
				.where((u) => u.age > 100)
				.first()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/no elements/)
		const fallback: User = { id: 0, name: 'Fallback', age: 0, department: 'X' }
		expect(
			await provider
				.from<User>('users')
				.where((u) => u.age > 100)
				.firstOrDefault(null, fallback)
		).to.deep.equal(fallback)
		expect(
			await fromArray(arrayUsers)
				.where((u) => u.age > 100)
				.firstOrDefault(null, fallback)
		).to.deep.equal(fallback)
	})
	it('duplicate single throws; LIMIT 2 probe in one statement', async () => {
		let err: unknown = null
		try {
			await provider
				.from<User>('users')
				.where((u) => u.department === 'HR')
				.single()
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/more than one/)
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql.toLowerCase()).to.contain('limit')
		expect(executedQueries[0].bindings).to.include(2)
		let localErr: unknown = null
		try {
			await fromArray(arrayUsers)
				.where((u) => u.department === 'HR')
				.single()
		} catch (e) {
			localErr = e
		}
		expect((localErr as Error).message).to.match(/more than one/)
	})
	it('last over ordered sequence uses reversed ordering + LIMIT 1', async () => {
		const remote = await provider
			.from<User>('users')
			.orderBy((u) => u.age)
			.last()
		const local = await fromArray(arrayUsers)
			.orderBy((u) => u.age)
			.last()
		expect(remote).to.deep.equal(local)
		expect(remote.name).to.equal('Charlie')
		expect(executedQueries).to.have.length(1)
		expect(executedQueries[0].sql.toLowerCase()).to.contain('limit')
	})
	it('elementAt bounds agree (row / throw / fallback)', async () => {
		const remote = await provider
			.from<User>('users')
			.orderBy((u) => u.age)
			.elementAt(1)
		const local = await fromArray(arrayUsers)
			.orderBy((u) => u.age)
			.elementAt(1)
		expect(remote).to.deep.equal(local)
		const fb: User = { id: 0, name: 'FB', age: 0, department: 'X' }
		expect(await provider.from<User>('users').elementAtOrDefault(99, fb)).to.deep.equal(fb)
		let err: unknown = null
		try {
			await provider.from<User>('users').elementAt(99)
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/out of range/)
	})
	it('unordered last probes COUNT + OFFSET without full buffering', async () => {
		clearQueries()
		const remote = await provider.from<User>('users').last()
		const local = await fromArray(arrayUsers).last()
		expect(remote).to.deep.equal(local)
		// COUNT probe + one OFFSET/LIMIT row fetch — never full materialization.
		expect(executedQueries).to.have.length(2)
		expect(executedQueries[0].sql.toLowerCase()).to.contain('count')
		expect(executedQueries[1].sql.toLowerCase()).to.contain('limit')
	})
})
