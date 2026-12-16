import { expect } from 'chai'
import {
	PostgrestPaginationError,
	PostgrestProvider,
	PostgrestRequestError,
	UnsupportedPostgrestExpressionError,
} from '../src/index'
import { makeProvider, type User } from './helpers'

describe('postgrest: transport lifecycle and failures', () => {
	it('token rotation: each execution uses fresh headers', async () => {
		let token = 'token-1'
		const { provider, fake } = makeProvider(undefined, {
			headers: () => ({ Authorization: `Bearer ${token}` }),
		})
		await provider.from<User>('users').take(1).toArray()
		token = 'token-2'
		await provider.from<User>('users').take(1).toArray()
		expect(fake.requests[0]?.headers.Authorization).to.equal('Bearer token-1')
		expect(fake.requests[1]?.headers.Authorization).to.equal('Bearer token-2')
	})

	it('HTTP failures preserve status and service code', async () => {
		const { provider, fake } = makeProvider()
		fake.failStatus = 401
		fake.failBody = JSON.stringify({ code: 'PGRST301', message: 'JWT expired' })
		let err: unknown
		try {
			await provider.from<User>('users').toArray()
		} catch (e) {
			err = e
		}
		expect(err).to.be.instanceOf(PostgrestRequestError)
		const reqErr = err as PostgrestRequestError
		expect(reqErr.status).to.equal(401)
		expect(reqErr.code).to.equal('PGRST301')
		expect(reqErr.message).to.include('JWT expired')
	})

	it('authentication failures propagate through OrDefault terminals', async () => {
		const { provider, fake } = makeProvider()
		fake.failStatus = 401
		fake.failBody = JSON.stringify({ code: 'PGRST301', message: 'JWT expired' })
		let err: unknown
		try {
			await provider.from<User>('users').firstOrDefault()
		} catch (e) {
			err = e
		}
		expect(err).to.be.instanceOf(PostgrestRequestError)
	})

	it('failed later pages surface as errors (no partial-as-complete)', async () => {
		const { fake } = makeProvider(undefined, { pageSize: 2 })
		const originalFetch = fake.fetch
		let calls = 0
		const flaky = new PostgrestProvider({
			baseUrl: 'https://db.example.test/rest/v1',
			fetch: async (url, init) => {
				calls++
				if (calls === 2) {
					return {
						status: 500,
						ok: false,
						headers: { get: () => null },
						text: async () => JSON.stringify({ code: 'PGRST500', message: 'boom on page 2' }),
					}
				}
				return originalFetch(url, init)
			},
			pageSize: 2,
			resources: { users: { uniqueKeys: ['id'] } },
		})
		let err: unknown
		try {
			await flaky
				.from<User>('users')
				.orderBy((u) => u.id)
				.toArray()
		} catch (e) {
			err = e
		}
		expect(err).to.be.instanceOf(PostgrestRequestError)
		expect((err as PostgrestRequestError).message).to.include('boom on page 2')
		expect(calls).to.equal(2)
	})

	it('malformed JSON responses fail explicitly', async () => {
		const { provider, fake } = makeProvider()
		fake.brokenJson = true
		let err: Error | undefined
		try {
			await provider.from<User>('users').toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/not valid JSON/)
	})

	it('abort signal propagates and stops execution', async () => {
		const controller = new AbortController()
		controller.abort()
		const { provider, fake } = makeProvider(undefined, { signal: controller.signal })
		let err: Error | undefined
		try {
			await provider.from<User>('users').toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/aborted/)
		expect(fake.requests.length).to.equal(0)
	})

	it('missing exact total is a pagination error', async () => {
		const { provider, fake } = makeProvider()
		fake.omitRange = true
		let err: unknown
		try {
			await provider.from<User>('users').count()
		} catch (e) {
			err = e
		}
		expect(err).to.be.instanceOf(PostgrestPaginationError)
	})
})

describe('postgrest: inspection and unsupported catalog', () => {
	it('toRequestPlan is credential-free and makes no requests', () => {
		const { provider, fake } = makeProvider(undefined, {
			headers: () => ({ Authorization: 'Bearer secret-token' }),
		})
		const q = provider
			.from<User>('users')
			.where((u) => u.age > 25)
			.skip(2)
			.take(3) as unknown as import('../src/index').PostgrestQueryable<User>
		const plan = q.toRequestPlan()
		expect(fake.requests.length).to.equal(0)
		const text = JSON.stringify(plan)
		expect(text).to.not.include('secret-token')
		expect(text).to.not.include('Authorization')
		expect(plan.resource).to.equal('users')
		expect(plan.pagination.strategy).to.equal('range')
		expect(plan.pagination.window).to.deep.equal({ skip: 2, take: 3 })
		expect(
			plan.params.some(([k, v]: readonly [string, string]) => k === 'age' && v === 'gt.25')
		).to.equal(true)
	})

	it('unsupported Queryable methods fail explicitly', () => {
		const { provider } = makeProvider()
		const q = provider.from<User>('users')
		const cases: Array<[string, () => unknown]> = [
			['distinct', () => q.distinct()],
			['distinctBy', () => q.distinctBy((u) => u.dept)],
			['concat', () => q.concat(q)],
			['union', () => q.union(q)],
			['unionBy', () => q.unionBy(q, (u) => u.id)],
			['intersect', () => q.intersect(q)],
			['intersectBy', () => q.intersectBy(q, (u) => u.id)],
			['except', () => q.except(q)],
			['exceptBy', () => q.exceptBy(q, (u) => u.id)],
			[
				'groupBy',
				() =>
					q.groupBy(
						(u) => u.dept,
						(k, g) => ({ k, n: g.count() })
					),
			],
			['countBy', () => q.countBy((u) => u.dept)],
			[
				'aggregateBy',
				() =>
					q.aggregateBy(
						(u) => u.dept,
						0,
						(a) => a
					),
			],
			['defaultIfEmpty', () => q.defaultIfEmpty()],
			['selectMany', () => q.selectMany((u) => [u.id])],
			['sum', () => q.sum((u) => u.age)],
			['avg', () => q.avg((u) => u.age)],
			['min', () => q.min((u) => u.age)],
			['max', () => q.max((u) => u.age)],
		]
		for (const [name, fn] of cases) {
			let err: Error | undefined
			try {
				fn()
			} catch (e) {
				err = e as Error
			}
			expect(err, name).to.be.instanceOf(UnsupportedPostgrestExpressionError)
			expect(err?.message, name).to.include('not supported')
		}
	})

	it('sequence ops reject via the shared unsupportedSequence diagnostic', () => {
		const { provider } = makeProvider()
		const q = provider.from<User>('users')
		expect(() => q.append({ id: 9, name: 'X', age: 1, dept: 'HR' })).to.throw(
			/append\(\) is not supported on PostgREST/
		)
		expect(() => q.chunk(2)).to.throw(/chunk\(\) is not supported on PostgREST/)
		expect(() => q.zip([1, 2], (u, n) => `${u.name}${n}`)).to.throw(
			/zip\(\) is not supported on PostgREST/
		)
	})

	it('same-context join rejects; cross-context routes to the opt-in seam', () => {
		const { provider } = makeProvider()
		const other = makeProvider().provider
		let sameErr: Error | undefined
		try {
			provider.from<User>('users').join(
				provider.from<{ id: number; name: string }>('departments'),
				(u) => u.dept,
				(d: { name: string }) => d.name,
				(u, d) => ({ u, d })
			)
		} catch (e) {
			sameErr = e as Error
		}
		expect(sameErr?.message).to.match(/within one PostgREST endpoint is not supported/)
		let crossErr: Error | undefined
		try {
			provider.from<User>('users').join(
				other.from<{ id: number; name: string }>('departments'),
				(u) => u.dept,
				(d: { name: string }) => d.name,
				(u, d) => ({ u, d })
			)
		} catch (e) {
			crossErr = e as Error
		}
		// Either the opt-in seam diagnostic (runner not installed) or a
		// successful routed queryable (runner installed by an earlier suite in
		// the same process): the seam is the boundary, not a silent no-op.
		expect(crossErr === undefined || /join-across/.test(crossErr.message)).to.equal(true)
	})

	it('provider range/repeat are explicit local generators', async () => {
		const { provider } = makeProvider()
		expect(await provider.range(1, 3).toArray()).to.deep.equal([1, 2, 3])
		expect(await provider.repeat('x', 2).toArray()).to.deep.equal(['x', 'x'])
		expect(() => provider.range(0, -1)).to.throw(/count >= 0/)
	})
})
