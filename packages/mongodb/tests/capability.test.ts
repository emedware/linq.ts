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
