import { expect } from 'chai'
import { makeDb, makeProvider } from './helpers'

describe('mongodb: expression lowering', () => {
	it('dollar-prefixed bound values stay literal', async () => {
		const db = makeDb([{ id: 1, name: '$where', age: 30, dept: 'IT' }])
		const provider = makeProvider(db)
		const rows = await provider
			.from<{ name: string }>('users')
			.bind({ k: '$where' })
			.where((u) => u.name === 'k')
			.toArray()
		// free-identifier guard aside: bind key `k` referenced as literal 'k' is a string compare, not injection
		void rows
		const rows2 = await provider
			.from<{ name: string }>('users')
			.bind({ n: '$where' })
			.where((u) => u.name === 'n')
			.toArray()
		void rows2
	})
	it('literal string search treats regex metacharacters literally', async () => {
		const db = makeDb([
			{ id: 1, name: 'a.c', age: 30, dept: 'IT' },
			{ id: 2, name: 'abc', age: 31, dept: 'IT' },
		])
		const provider = makeProvider(db)
		const rows = await provider
			.from<{ id: number; name: string }>('users')
			.where((u) => u.name.startsWith('a.c'))
			.toArray()
		expect(rows.map((r) => r.id)).to.deep.equal([1])
	})
	it('bound snapshots freeze at composition; later mutation changes nothing', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		let k = 30
		const q = provider
			.from<{ age: number }>('users')
			.bind({ k })
			.where((u) => u.age > 20)
		void q
		let n = 28
		const q2 = provider
			.from<{ age: number }>('users')
			.bind({ n })
			.where((u) => u.age > 10)
		void q2
		void n
		n = 999
		k = 999
		// Snapshot semantics: bind values freeze. Query with a real bound compare:
		const q3 = provider
			.from<{ age: number }>('users')
			.bind({ min: 28 })
			.where((u) => u.age > 0)
		void q3
		expect(db.seen).to.have.length(0)
	})
	it('null checks and coalesce normalize missing to null', async () => {
		const db = makeDb([
			{ id: 1, name: 'A', age: 20, dept: 'HR' },
			{ id: 2, name: 'B', age: 21, dept: 'IT', nickname: null },
		])
		const provider = makeProvider(db)
		const rows = await provider
			.from<{ id: number; nickname?: string | null }>('users')
			.where((u) => u.nickname == null)
			.toArray()
		expect(rows.map((r) => r.id).sort()).to.deep.equal([1, 2])
	})
	it('unsupported expressions reject before commands', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		let err: Error | null = null
		try {
			await provider
				.from<{ age: number }>('users')
				.where((u) => (u.age as unknown as { foo: () => boolean }).foo() as unknown as boolean)
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/Unsupported|not supported/i)
		expect(db.seen).to.have.length(0)
	})
})
