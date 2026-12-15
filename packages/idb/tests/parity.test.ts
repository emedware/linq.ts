import './setup'
import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-aggregate'
import { from as fromMem } from '@linq.ts/core/provide'
import { expect } from 'chai'
import { makeProvider, SEED, seed, type User } from './helpers'

describe('idb: aggregates/materializers/element parity', () => {
	it('count/sum/avg/min/max/any/all/contains/first/single/last/elementAt match memory', async () => {
		const provider = makeProvider()
		await seed(provider)
		const mem = fromMem(SEED)
		const q = () => provider.from<User>('users')
		expect(await q().count()).to.equal(await mem.count())
		expect(await q().sum((u) => u.age)).to.equal(await mem.sum((u) => u.age))
		expect(await q().avg((u) => u.age)).to.equal(await mem.avg((u) => u.age))
		expect(await q().min((u) => u.age)).to.equal(await mem.min((u) => u.age))
		expect(await q().max((u) => u.age)).to.equal(await mem.max((u) => u.age))
		expect(await q().any((u) => u.age > 30)).to.equal(await mem.any((u) => u.age > 30))
		expect(await q().all((u) => u.age > 20)).to.equal(await mem.all((u) => u.age > 20))
		expect(await q().contains({ id: 2, name: 'Bob', age: 30, department: 'IT' })).to.equal(true)
		expect(await q().first()).to.deep.equal(await mem.first())
		expect(await q().single((u) => u.id === 1)).to.deep.equal(await mem.single((u) => u.id === 1))
		expect(await q().last()).to.deep.equal(await mem.last())
		expect(await q().elementAt(2)).to.deep.equal(await mem.elementAt(2))
		expect([...(await q().toDictionary((u) => u.id))]).to.deep.equal([
			...(await mem.toDictionary((u) => u.id)),
		])
		expect([...(await q().toLookup((u) => u.department))]).to.deep.equal([
			...(await mem.toLookup((u) => u.department)),
		])
		expect([...(await q().toHashSet())]).to.deep.equal([...(await mem.toHashSet())])
	})
	it('empty single throws InvalidOperationException like memory', async () => {
		const provider = makeProvider()
		await seed(provider)
		try {
			await provider
				.from<User>('users')
				.where((u) => u.age > 1000)
				.single()
			expect.fail('should throw')
		} catch (e) {
			expect((e as Error).name).to.equal('InvalidOperationException')
			expect(String((e as Error).message)).to.contain('single')
		}
	})
	it('shared sequence ops reject explicitly without fetching', async () => {
		const provider = makeProvider()
		await seed(provider)
		const q = provider.from<User>('users') as unknown as Record<string, (...a: never[]) => unknown>
		for (const op of [
			'append',
			'prepend',
			'skipWhile',
			'takeWhile',
			'skipLast',
			'takeLast',
			'chunk',
			'zip',
		]) {
			expect(q[op], op).to.be.a('function')
			expect(() => q[op](...([] as never[])), op).to.throw(`${op}() is not supported on IndexedDB`)
		}
		// No terminal ran, so nothing was read beyond the seed insert.
		expect(await provider.from<User>('users').count()).to.equal(SEED.length)
	})

	it('set ops + joins/groupBy match memory (client materialised inner)', async () => {
		const provider = makeProvider()
		await seed(provider)
		const mem = fromMem(SEED)
		const other = [
			{ id: 2, name: 'Bob', age: 30, department: 'IT' },
			{ id: 9, name: 'Zed', age: 99, department: 'X' },
		] as User[]
		expect(await provider.from<User>('users').union(other).toArray()).to.deep.equal(
			await mem.union(other).toArray()
		)
		expect(await provider.from<User>('users').intersect(other).toArray()).to.deep.equal(
			await mem.intersect(other).toArray()
		)
		expect(await provider.from<User>('users').except(other).toArray()).to.deep.equal(
			await mem.except(other).toArray()
		)
		expect(
			await provider
				.from<User>('users')
				.distinctBy((u) => u.department)
				.toArray()
		).to.deep.equal(await mem.distinctBy((u) => u.department).toArray())
		const joined = await provider
			.from<User>('users')
			.join(
				other,
				(o) => o.id,
				(i) => i.id,
				(o, i) => ({ o: o.name, i: i!.name })
			)
			.toArray()
		const memJoined = await mem
			.join(
				other,
				(o) => o.id,
				(i) => i.id,
				(o, i) => ({ o: o.name, i: i!.name })
			)
			.toArray()
		expect(joined).to.deep.equal(memJoined)
		const grouped = await provider
			.from<User>('users')
			.groupBy(
				(u) => u.department,
				(k, g) => ({ k, n: g.count() })
			)
			.toArray()
		const memGrouped = await mem
			.groupBy(
				(u) => u.department,
				(k, g) => ({ k, n: g.count() })
			)
			.toArray()
		expect(grouped).to.deep.equal(memGrouped)
	})
})
