import { expect } from 'chai'
import { makeProvider, SEED, type User } from './helpers'

describe('postgrest: counts and bounded terminals', () => {
	it('exact count reflects the composed window', async () => {
		const { provider } = makeProvider()
		const total = await provider.from<User>('users').count()
		expect(total).to.equal(SEED.length)
		const windowed = await provider.from<User>('users').skip(2).take(3).count()
		expect(windowed).to.equal(3)
		const capped = await provider.from<User>('users').skip(4).take(10).count()
		expect(capped).to.equal(2)
		const filtered = await provider
			.from<User>('users')
			.where((u) => u.dept === 'HR')
			.count()
		expect(filtered).to.equal(3)
		const zero = await provider.from<User>('users').take(0).count()
		expect(zero).to.equal(0)
	})

	it('count larger than the requested window is capped by the window', async () => {
		const { provider, fake } = makeProvider()
		const n = await provider.from<User>('users').take(1).count()
		expect(n).to.equal(1)
		expect(fake.requests.length).to.equal(1)
	})

	it('any/first are bounded probes', async () => {
		const { provider, fake } = makeProvider()
		expect(await provider.from<User>('users').any((u) => u.age > 100)).to.equal(false)
		expect(await provider.from<User>('users').any((u) => u.age > 25)).to.equal(true)
		const first = await provider
			.from<User>('users')
			.orderBy((u) => u.age)
			.first((u) => u.age > 25)
		expect(first.name).to.equal('David')
		expect(fake.requests.length).to.be.below(10)
	})

	it('first on empty throws the shared empty error; OrDefault returns default', async () => {
		const { provider } = makeProvider()
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.where((u) => u.age > 100)
				.first()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.include('no elements')
		const dft = await provider
			.from<User>('users')
			.where((u) => u.age > 100)
			.firstOrDefault()
		expect(dft).to.equal(null)
	})

	it('single detects a second row across capped pages', async () => {
		const { provider, fake } = makeProvider(undefined, { pageSize: 1 })
		fake.serverCap = 1
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.where((u) => u.dept === 'IT')
				.single()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.include('more than one')
	})

	it('single/singleOrDefault empty and cardinality behavior', async () => {
		const { provider } = makeProvider()
		const one = await provider
			.from<User>('users')
			.where((u) => u.id === 2)
			.single()
		expect(one.name).to.equal('Bob')
		const none = await provider
			.from<User>('users')
			.where((u) => u.id === 99)
			.singleOrDefault()
		expect(none).to.equal(null)
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.where((u) => u.dept === 'IT')
				.singleOrDefault()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.include('more than one')
	})

	it('elementAt / elementAtOrDefault', async () => {
		const { provider } = makeProvider()
		const third = await provider
			.from<User>('users')
			.orderBy((u) => u.id)
			.elementAt(2)
		expect(third.name).to.equal('Charlie')
		const missing = await provider.from<User>('users').elementAtOrDefault(99)
		expect(missing).to.equal(null)
		let err: Error | undefined
		try {
			await provider.from<User>('users').elementAt(99)
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.include('out of range')
	})

	it('last/lastOrDefault materialize through the window', async () => {
		const { provider } = makeProvider()
		const last = await provider
			.from<User>('users')
			.orderBy((u) => u.id)
			.last()
		expect(last.id).to.equal(6)
		const none = await provider
			.from<User>('users')
			.where((u) => u.age > 100)
			.lastOrDefault()
		expect(none).to.equal(null)
	})

	it('all() probes for a counterexample', async () => {
		const { provider } = makeProvider()
		expect(await provider.from<User>('users').all((u) => u.age > 20)).to.equal(true)
		expect(await provider.from<User>('users').all((u) => u.age > 25)).to.equal(false)
	})

	it('minBy/maxBy order and bound', async () => {
		const { provider } = makeProvider()
		const youngest = await provider.from<User>('users').minBy((u) => u.age)
		expect(youngest?.name).to.equal('NoNick')
		const oldest = await provider.from<User>('users').maxBy((u) => u.age)
		expect(oldest?.name).to.equal('Charlie')
	})

	it('toDictionary/toLookup/toHashSet/toList consume materialized rows', async () => {
		const { provider } = makeProvider()
		const dict = await provider.from<User>('users').toDictionary((u) => u.id)
		expect(dict.get(3)?.name).to.equal('Charlie')
		const lookup = await provider.from<User>('users').toLookup((u) => u.dept)
		expect(lookup.get('HR')?.length).to.equal(3)
		const set = await provider.from<User>('users').toHashSet()
		expect(set.size).to.equal(SEED.length)
		const list = await provider
			.from<User>('users')
			.orderBy((u) => u.id)
			.toList()
		expect(list.map((u) => u.id)).to.deep.equal([1, 2, 3, 4, 5, 6])
	})

	it('aggregate folds materialized rows locally', async () => {
		const { provider } = makeProvider()
		const total = await provider.from<User>('users').aggregate(0, (acc, u) => acc + u.age)
		expect(total).to.equal(SEED.reduce((s, u) => s + u.age, 0))
	})
})
