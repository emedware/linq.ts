import { expect } from 'chai'
import { makeProvider, type User } from './helpers'

describe('postgrest: projection, ordering, and windows', () => {
	it('flat aliased projections return exactly the requested shape', async () => {
		const { provider, fake } = makeProvider()
		const rows = await provider
			.from<User>('users')
			.orderBy((u) => u.name)
			.select((u) => ({ label: u.name, years: u.age }))
			.toArray()
		expect(rows[0]).to.deep.equal({ label: 'Alice', years: 25 })
		expect(Object.keys(rows[0] as object).sort()).to.deep.equal(['label', 'years'])
		const last = fake.requests[fake.requests.length - 1] as { params: URLSearchParams }
		expect(last.params.get('select')).to.include('label:name')
		// Hidden unique key fetched for paging, stripped from output above.
		expect(last.params.get('select')).to.include('id')
	})

	it('scalar projections unwrap to the field value', async () => {
		const { provider } = makeProvider()
		const rows = await provider
			.from<User>('users')
			.orderBy((u) => u.id)
			.select((u) => u.name)
			.toArray()
		expect(rows).to.deep.equal(['Alice', 'Bob', 'Charlie', 'David', 'NoNick', 'NullNick'])
	})

	it('computed projections reject before requests', async () => {
		const { provider, fake } = makeProvider()
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.select((u) => ({ next: u.age + 1 }))
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/Unsupported PostgREST/)
		expect(fake.requests.length).to.equal(0)
	})

	it('nested projections reject before requests', async () => {
		const { provider, fake } = makeProvider()
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.select((u) => ({ info: { name: u.name } }))
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/Unsupported PostgREST/)
		expect(fake.requests.length).to.equal(0)
	})

	it('thenBy chains append ordering keys', async () => {
		const { provider, fake } = makeProvider()
		const rows = await provider
			.from<User>('users')
			.orderBy((u) => u.dept)
			.thenByDescending((u) => u.age)
			.toArray()
		// dept asc, then age desc: HR 35/25/22 -> ids 3,1,5; IT 30/28/24 -> ids 2,4,6
		expect(rows.map((u) => u.id)).to.deep.equal([3, 1, 5, 2, 4, 6])
		const last = fake.requests[fake.requests.length - 1] as { params: URLSearchParams }
		expect(last.params.get('order')).to.include('dept.asc')
		expect(last.params.get('order')).to.include('age.desc')
		expect(last.params.get('order')).to.include('id.asc')
	})

	it('skip/take windows normalize algebraically', async () => {
		const { provider } = makeProvider()
		const rows = await provider
			.from<User>('users')
			.orderBy((u) => u.id)
			.skip(1)
			.skip(1)
			.take(3)
			.take(2)
			.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([3, 4])
	})

	it('filter after window rejects with zero requests', async () => {
		const { provider, fake } = makeProvider()
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.take(2)
				.where((u) => u.age > 25)
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/after skip\/take/)
		expect(fake.requests.length).to.equal(0)
	})

	it('reorder after window rejects with zero requests', async () => {
		const { provider, fake } = makeProvider()
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.take(2)
				.orderBy((u) => u.age)
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/after skip\/take/)
		expect(fake.requests.length).to.equal(0)
	})

	it('second select rejects before requests', async () => {
		const { provider, fake } = makeProvider()
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.select((u) => ({ name: u.name }))
				.select((u) => ({ renamed: u.name }))
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/second select/)
		expect(fake.requests.length).to.equal(0)
	})

	it('reverse flips a present ordering', async () => {
		const { provider } = makeProvider()
		const rows = await provider
			.from<User>('users')
			.orderBy((u) => u.id)
			.reverse()
			.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([6, 5, 4, 3, 2, 1])
	})

	it('reverse without ordering rejects explicitly', () => {
		const { provider } = makeProvider()
		expect(() => provider.from<User>('users').reverse()).to.throw(/without ordering/)
	})

	it('memory parity on supported inputs', async () => {
		const { provider } = makeProvider()
		const rows = await provider
			.from<User>('users')
			.where((u) => u.dept === 'HR')
			.orderByDescending((u) => u.age)
			.select((u) => ({ name: u.name, age: u.age }))
			.skip(1)
			.take(1)
			.toArray()
		// HR rows by age desc: Charlie(35), Alice(25), NoNick(22) -> skip 1, take 1
		expect(rows).to.deep.equal([{ name: 'Alice', age: 25 }])
	})
})
