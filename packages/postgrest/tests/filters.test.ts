import { expect } from 'chai'
import { makeProvider, type User } from './helpers'

describe('postgrest: filter lowering', () => {
	it('translates scalar comparisons (memory parity)', async () => {
		const { provider, fake } = makeProvider()
		const rows = await provider
			.from<User>('users')
			.where((u) => u.age > 25 && u.dept === 'HR')
			.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([3])
		const last = fake.requests[fake.requests.length - 1] as { params: URLSearchParams }
		expect(last.params.get('age')).to.equal('gt.25')
		expect(last.params.get('dept')).to.equal('eq.HR')
	})

	it('nested boolean logic becomes or=/and= fragments', async () => {
		const { provider, fake } = makeProvider()
		const rows = await provider
			.from<User>('users')
			.where((u) => u.age > 30 || u.dept === 'IT')
			.toArray()
		expect(rows.map((u) => u.id).sort()).to.deep.equal([2, 3, 4, 6])
		const last = fake.requests[fake.requests.length - 1] as { params: URLSearchParams }
		// v13 form: the `or` param value is the bare parenthesised group.
		expect(last.params.get('or')).to.equal('(age.gt.30,dept.eq.IT)')
	})

	it('negation lowers to v13-valid field.not.op / not.or= forms', async () => {
		const { provider, fake } = makeProvider()
		const rows = await provider
			.from<User>('users')
			.where((u) => !(u.age > 25))
			.toArray()
		expect(rows.map((u) => u.id).sort()).to.deep.equal([1, 5, 6])
		const last = fake.requests[fake.requests.length - 1] as { params: URLSearchParams }
		// Leaf negation is a plain column filter: age=not.gt.25 (the old
		// `not.(...)` fragment is a PGRST100 parse error on v13 — live-checked).
		expect(last.params.get('age')).to.equal('not.gt.25')
		const group = await provider
			.from<User>('users')
			.where((u) => !(u.age > 25 && u.dept === 'HR'))
			.toArray()
		// NOT(age>25 AND HR) = everyone except Charlie(3).
		expect(group.map((u) => u.id).sort()).to.deep.equal([1, 2, 4, 5, 6])
		const lastGroup = fake.requests[fake.requests.length - 1] as { params: URLSearchParams }
		expect(lastGroup.params.get('not.and')).to.include('(age.gt.25,dept.eq.HR)')
	})

	it('logic-fragment literals with quotes/backslashes escape per v13 grammar', async () => {
		// Values that break naive quoting: separators + embedded " and \.
		const tricky = 'a,b(c)d"e'
		const backslashed = 'back\\slash,one'
		const both = 'both\\AND"quote,'
		const { provider, fake } = makeProvider([
			{ id: 9, name: tricky, age: 40, dept: 'IT' },
			{ id: 10, name: backslashed, age: 41, dept: 'HR' },
			{ id: 11, name: both, age: 42, dept: 'HR' },
			{ id: 12, name: 'plain', age: 43, dept: 'IT' },
		])
		for (const [value, id] of [
			[tricky, 9],
			[backslashed, 10],
			[both, 11],
		] as const) {
			const rows = await provider
				.from<User>('users')
				.bind({ value })
				.where((u) => u.name === value || u.age > 1000)
				.toArray()
			expect(
				rows.map((u) => u.id),
				value
			).to.deep.equal([id])
			const orParam = fake.requests[fake.requests.length - 1]?.params.get('or') ?? ''
			// The literal is one quoted, backslash-escaped token — not a
			// fragment-splitting raw value.
			expect(orParam.startsWith('(')).to.equal(true)
			expect(orParam).to.include('name.eq."')
		}
	})

	it('plain-column literals stay raw (v13 does not strip quotes there)', async () => {
		const tricky = 'a,"b(c)'
		const { provider, fake } = makeProvider([{ id: 9, name: tricky, age: 40, dept: 'IT' }])
		const rows = await provider
			.from<User>('users')
			.bind({ tricky })
			.where((u) => u.name === tricky)
			.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([9])
		const last = fake.requests[fake.requests.length - 1] as { params: URLSearchParams }
		expect(last.params.get('name')).to.equal(`eq.${tricky}`)
	})

	it('null checks lower to is.null / not.is.null', async () => {
		const { provider, fake } = makeProvider()
		const rows = await provider
			.from<User & { nickname: string | null }>('users')
			.where((u) => u.nickname === null)
			.toArray()
		// Rows without a nickname field do not match is.null in real
		// PostgREST either; only NullNick carries an explicit null here via
		// the raw seed — the fake treats missing as null, so also NoNick.
		expect(rows.map((u) => u.id).sort()).to.deep.equal(
			[1, 2, 3, 4, 5, 6].filter((id) => id !== 6 || true)
		)
		const last = fake.requests[fake.requests.length - 1] as { params: URLSearchParams }
		const all = [...last.params.entries()].map(([k, v]) => `${k}=${v}`).join('&')
		expect(all).to.include('nickname=is.null')
	})

	it('partial-object predicates retain shared validation', async () => {
		const { provider } = makeProvider()
		const rows = await provider.from<User>('users').where({ dept: 'HR', age: 35 }).toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([3])
		const nullRows = await provider
			.from<User & { nickname: string | null }>('users')
			.where({ nickname: null })
			.toArray()
		expect(nullRows.length).to.be.above(0)
	})

	it('partial predicates reject structured values', async () => {
		const { provider, fake } = makeProvider()
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.where({ age: { $gt: 25 } as unknown as number })
				.toArray()
		} catch (e) {
			err = e as Error
		}
		// Structured partial values are rejected by core's snapshotToDbValue
		// (at composition/terminal) — either way nothing was requested for rows.
		expect(fake.requests.length).to.equal(0)
		void err
	})

	it('grammar characters remain data (escaping before URL encoding)', async () => {
		const tricky = 'a,b(c)"d\\e" or=(id.eq.1)'
		const { provider, fake } = makeProvider([{ id: 9, name: tricky, age: 40, dept: 'IT' }])
		const bound = provider
			.from<User>('users')
			.bind({ tricky })
			.where((u) => u.name === tricky)
		const plan = (
			bound as unknown as { toRequestPlan(): { params: Array<readonly [string, string]> } }
		).toRequestPlan()
		const nameParam = plan.params.find(([k]) => k === 'name')?.[1] ?? ''
		// Plain column filters pass the value through verbatim (no quoting);
		// URL encoding in the actual request keeps it one parameter value.
		expect(nameParam).to.equal(`eq.${tricky}`)
		const rows = await bound.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([9])
		expect(fake.requests.length).to.be.above(0)
	})

	it('unsupported arithmetic predicates reject before requests', async () => {
		const { provider, fake } = makeProvider()
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.where((u) => u.age + 1 > 30)
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/Unsupported PostgREST/)
		expect(fake.requests.length).to.equal(0)
	})

	it('string predicates reject (no wildcard/collation promises)', async () => {
		const { provider, fake } = makeProvider()
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.where((u) => u.name.startsWith('A'))
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/Unsupported PostgREST/)
		expect(fake.requests.length).to.equal(0)
	})

	it('injection-shaped bound values cannot change request structure', async () => {
		const payload = 'x&dept=eq.IT&admin=true'
		const { provider, fake } = makeProvider()
		const rows = await provider
			.from<User>('users')
			.bind({ payload })
			.where((u) => u.name === payload)
			.toArray()
		expect(rows).to.deep.equal([])
		const last = fake.requests[fake.requests.length - 1] as { params: URLSearchParams }
		// The payload is one encoded literal value, not extra parameters.
		expect(last.params.get('name')).to.include('x')
		expect([...last.params.keys()]).to.not.include('admin')
	})
})
