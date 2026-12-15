import { expect } from 'chai'
import { makeDb, makeProvider } from './helpers'

describe('mongodb: explicit capability limits', () => {
	const cases: { name: string; run: (p: ReturnType<typeof makeProvider>) => unknown }[] = [
		{ name: 'union', run: (p) => p.from('users').union([]) },
		{ name: 'distinct', run: (p) => p.from('users').distinct() },
		{ name: 'selectMany', run: (p) => p.from('users').selectMany(() => []) },
		{ name: 'defaultIfEmpty', run: (p) => p.from('users').defaultIfEmpty() },
		{
			name: 'aggregateBy',
			run: (p) =>
				p.from('users').aggregateBy(
					(u: unknown) => u,
					0,
					(a) => a
				),
		},
		{
			name: 'groupJoin',
			run: (p) =>
				p.from('users').groupJoin(
					[],
					(u: unknown) => u,
					(x: unknown) => x,
					(o: unknown) => o
				),
		},
	]
	for (const c of cases) {
		it(`${c.name} rejects explicitly without commands`, async () => {
			const db = makeDb()
			const provider = makeProvider(db)
			let err: Error | null = null
			try {
				c.run(provider)
			} catch (e) {
				err = e as Error
			}
			expect(err?.message, c.name).to.match(/not supported on MongoDB/)
			expect(db.seen).to.have.length(0)
		})
	}
	it('shared sequence ops reject explicitly without fetching', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const q = provider.from('users') as unknown as Record<string, (...a: never[]) => unknown>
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
			expect(() => q[op](...([] as never[])), op).to.throw(`${op}() is not supported on MongoDB`)
		}
		expect(db.seen).to.have.length(0)
	})

	it('sequence ops chain after explicit client-row evaluation (cast)', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const client = provider.from('users').cast((u) => u)
		const promise = client.append({ id: 9, name: 'Zed', age: 99, dept: 'HR' } as never).toArray()
		expect(promise).to.be.instanceOf(Promise)
		const rows = await promise
		expect(rows).to.have.length(5)
		const names = (await client.chunk(2).toArray()).flat().map((r) => (r as { name: string }).name)
		expect(names).to.include('Alice')
		expect(db.seen.length).to.be.greaterThan(0)
		// reverse/selectMany chain through the same memory adapter
		const reversed = await client
			.append({ id: 9, name: 'Zed', age: 99, dept: 'HR' } as never)
			.reverse()
			.toArray()
		expect(reversed.map((r) => (r as { name: string }).name)).to.deep.equal([
			'Zed',
			'David',
			'Charlie',
			'Bob',
			'Alice',
		])
		const flat = await client
			.selectMany((u) => {
				const row = u as unknown as { name: string; dept: string }
				return [row.name, row.dept]
			})
			.toArray()
		expect(flat).to.deep.equal(['Alice', 'HR', 'Bob', 'IT', 'Charlie', 'HR', 'David', 'IT'])
		expect(
			client
				.append({ id: 9 } as never)
				.reverse()
				.toArray()
		).to.be.instanceOf(Promise)
	})

	it('no unsupported operator silently fetches documents locally', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		let err: Error | null = null
		try {
			await provider
				.from<{ age: number }>('users')
				.where((u) => (u.age as unknown as { custom: () => boolean }).custom())
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err).to.not.equal(null)
		expect(db.seen).to.have.length(0)
	})
})
