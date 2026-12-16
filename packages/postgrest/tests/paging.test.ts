import { expect } from 'chai'
import { makeProvider, type User } from './helpers'

const MANY: User[] = Array.from({ length: 7 }, (_, i) => ({
	id: i + 1,
	name: `U${i + 1}`,
	age: 20 + i,
	dept: i % 2 === 0 ? 'HR' : 'IT',
}))

describe('postgrest: complete paged reads', () => {
	it('traverses server-capped pages without duplicates or truncation', async () => {
		const { provider, fake } = makeProvider(MANY as unknown as Record<string, unknown>[], {
			pageSize: 100,
		})
		fake.serverCap = 2
		const rows = await provider
			.from<User>('users')
			.orderBy((u) => u.id)
			.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([1, 2, 3, 4, 5, 6, 7])
		expect(fake.requests.length).to.be.at.least(3)
	})

	it('more-than-one-page reads via configured pageSize', async () => {
		const { provider, fake } = makeProvider(MANY as unknown as Record<string, unknown>[], {
			pageSize: 3,
		})
		const rows = await provider
			.from<User>('users')
			.orderBy((u) => u.id)
			.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([1, 2, 3, 4, 5, 6, 7])
		expect(fake.requests.length).to.equal(3)
	})

	it('hidden unique tie-breakers make paging deterministic under ties', async () => {
		const ties: User[] = Array.from({ length: 6 }, (_, i) => ({
			id: i + 1,
			name: `T${i + 1}`,
			age: 30,
			dept: 'HR',
		}))
		const { provider, fake } = makeProvider(ties as unknown as Record<string, unknown>[], {
			pageSize: 2,
		})
		const rows = await provider
			.from<User>('users')
			.orderBy((u) => u.age)
			.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([1, 2, 3, 4, 5, 6])
		const plan = (
			provider.from<User>('users').orderBy((u) => u.age) as unknown as {
				toRequestPlan(): { params: Array<readonly [string, string]> }
			}
		).toRequestPlan()
		const order = plan.params.find(([k]) => k === 'order')?.[1] ?? ''
		expect(order).to.include('age.asc')
		expect(order).to.include('id.asc')
		void fake
	})

	it('no unique keys + second page needed fails explicitly (not partial)', async () => {
		const { provider } = makeProvider(MANY as unknown as Record<string, unknown>[], {
			pageSize: 2,
			uniqueKeys: [],
		})
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.orderBy((u) => u.id)
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/unique tie-breaker/)
	})

	it('missing Content-Range fails explicitly', async () => {
		const { provider, fake } = makeProvider(MANY as unknown as Record<string, unknown>[])
		fake.omitRange = true
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.orderBy((u) => u.id)
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/Content-Range/)
	})

	it('empty resource materializes to []', async () => {
		const { provider } = makeProvider([])
		const rows = await provider.from<User>('users').toArray()
		expect(rows).to.deep.equal([])
	})

	it('skip beyond the end yields [] via 416/proven exhaustion', async () => {
		const { provider } = makeProvider(MANY as unknown as Record<string, unknown>[])
		const rows = await provider.from<User>('users').skip(50).toArray()
		expect(rows).to.deep.equal([])
	})

	it('page budget is enforced', async () => {
		const { provider } = makeProvider(MANY as unknown as Record<string, unknown>[], {
			pageSize: 1,
			maxPages: 2,
		})
		let err: Error | undefined
		try {
			await provider
				.from<User>('users')
				.orderBy((u) => u.id)
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/page budget/)
	})

	it('skip/take window respected across pages', async () => {
		const { provider, fake } = makeProvider(MANY as unknown as Record<string, unknown>[], {
			pageSize: 2,
		})
		const rows = await provider
			.from<User>('users')
			.orderBy((u) => u.id)
			.skip(2)
			.take(3)
			.toArray()
		expect(rows.map((u) => u.id)).to.deep.equal([3, 4, 5])
		expect(fake.requests.length).to.be.at.most(3)
	})

	it('iterator return stops pagination (no next page)', async () => {
		const { provider, fake } = makeProvider(MANY as unknown as Record<string, unknown>[], {
			pageSize: 2,
		})
		const seen: number[] = []
		for await (const u of provider.from<User>('users').orderBy((u) => u.id)) {
			seen.push(u.id)
			if (seen.length === 3) break
		}
		expect(seen).to.deep.equal([1, 2, 3])
		expect(fake.requests.length).to.be.at.most(2)
	})
})
