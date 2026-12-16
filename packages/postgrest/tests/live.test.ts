// Live parity tests against a pinned PostgREST server (task 4.1).
//
// Skipped unless POSTGREST_URL is set:
//   docker compose -f fixtures/postgrest/docker-compose.yml up -d
//   then `POSTGREST_URL=http://127.0.0.1:3000 pnpm test`.
// The CI job `postgrest-live.yml` provides the pinned fixture.
import { expect } from 'chai'
import { PostgrestProvider } from '../src/index'

const URL = process.env.POSTGREST_URL
const describeLive = URL ? describe : describe.skip

interface User {
	id: number
	name: string
	age: number
	dept: string
	nickname: string | null
}

describeLive('postgrest: live parity (pinned PostgREST)', () => {
	let provider: PostgrestProvider
	before(() => {
		provider = new PostgrestProvider({
			baseUrl: `${URL as string}`,
			resources: { users: { uniqueKeys: ['id'] } },
		})
	})

	it('server-capped multi-page reads return the full window', async () => {
		const rows = await provider
			.from<User>('users')
			.orderBy((u) => u.id)
			.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
	})

	it('filters, ordering, projection parity', async () => {
		const rows = await provider
			.from<User>('users')
			.where((u) => u.age > 25)
			.orderBy((u) => u.age)
			.select((u) => ({ name: u.name, age: u.age }))
			.toArray()
		expect(rows).to.deep.equal([
			{ name: 'David', age: 28 },
			{ name: 'Bob', age: 30 },
			{ name: 'Charlie', age: 35 },
			{ name: 'a,b(c)d"e', age: 40 },
			{ name: 'back\\slash,one', age: 41 },
			{ name: 'both\\AND"quote,', age: 42 },
			{ name: 'plain', age: 43 },
		])
	})

	it('grammar characters remain data against the live server', async () => {
		const tricky = 'a,b(c)d"e'
		const rows = await provider
			.from<User>('users')
			.bind({ tricky })
			.where((u) => u.name === tricky)
			.orderBy((u) => u.id)
			.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([7])
	})

	it('exact count is window-adjusted', async () => {
		expect(await provider.from<User>('users').count()).to.equal(10)
		expect(await provider.from<User>('users').skip(2).take(3).count()).to.equal(3)
		expect(
			await provider
				.from<User>('users')
				.where((u) => u.dept === 'HR')
				.count()
		).to.equal(5)
	})

	it('bounded probes across capped pages', async () => {
		const first = await provider
			.from<User>('users')
			.orderBy((u) => u.age)
			.first((u) => u.age > 25)
		expect(first.name).to.equal('David')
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

	it('skip/take window across pages', async () => {
		const rows = await provider
			.from<User>('users')
			.orderBy((u) => u.id)
			.skip(2)
			.take(3)
			.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([3, 4, 5])
	})

	it('quoted resource names encode as one path segment', async () => {
		const rows = await provider.from('Order Items').toArray()
		expect(rows.length).to.equal(2)
	})

	it('logic-fragment literals escape quotes/backslashes per v13 grammar', async () => {
		// or=(...) forces the value into a logic fragment, where v13 only
		// accepts a double-quoted token with \\ and \" escapes (live-verified;
		// naive wrapping is a PGRST100 / silently wrong match).
		for (const [value, id] of [
			['a,b(c)d"e', 7],
			['back\\slash,one', 8],
			['both\\AND"quote,', 9],
		] as const) {
			const rows = await provider
				.from<User>('users')
				.bind({ value })
				.where((u) => u.name === value || u.age > 1000)
				.orderBy((u) => u.id)
				.toArray()
			expect(
				rows.map((u) => u.id),
				value
			).to.deep.equal([id])
		}
		// Plain column filters stay raw: v13 does not strip quotes there.
		// NOTE: declare `tricky` in scope (not just via bind) — a free
		// reference makes esbuild rename locals to `tricky2`, which breaks
		// core's toString-based predicate parsing.
		const tricky = 'a,b(c)d"e'
		const rows = await provider
			.from<User>('users')
			.bind({ tricky })
			.where((u) => u.name === tricky)
			.orderBy((u) => u.id)
			.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([7])
	})

	it('negation uses v13-valid forms (leaf not.op, group not.or=/not.and=)', async () => {
		const leaf = await provider
			.from<User>('users')
			.where((u) => !(u.age > 25))
			.orderBy((u) => u.id)
			.toArray()
		expect(leaf.map((u) => u.id)).to.deep.equal([1, 5, 6])
		const group = await provider
			.from<User>('users')
			.where((u) => !(u.age > 25 && u.dept === 'HR'))
			.orderBy((u) => u.id)
			.toArray()
		// NOT(age>25 AND HR): excludes Charlie(3), back\slash(8), both&(9).
		expect(group.map((u) => u.id)).to.deep.equal([1, 2, 4, 5, 6, 7, 10])
	})
})
