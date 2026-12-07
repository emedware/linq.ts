import { WriteOnlyQueryable } from '@linq.ts/core'
import { expect } from 'chai'
import { provider, type User } from './provider'

function writeCmd(rows: User[] = []) {
	return new WriteOnlyQueryable<User>({
		runCount: async () => rows.length,
		runRows: async () => rows,
	})
}

describe('knex write-only queryable guards (2.2)', () => {
	it('join/groupJoin reject write-only inners at composition', () => {
		const q = provider.from<User>('users')
		const cmd = writeCmd()
		expect(() =>
			q.join(
				cmd as never,
				(o) => o.id,
				(i: User) => i.id,
				(o) => o
			)
		).to.throw(/write-only queryable/)
		expect(() =>
			q.groupJoin(
				cmd as never,
				(o) => o.id,
				(i: User) => i.id,
				(o) => o
			)
		).to.throw(/write-only queryable/)
	})

	it('set operations reject write-only others at composition', () => {
		const q = provider.from<User>('users')
		const cmd = writeCmd()
		for (const op of ['concat', 'union', 'intersect', 'except'] as const) {
			expect(() => q[op](cmd as never), op).to.throw(/write-only queryable/)
		}
		for (const op of ['unionBy', 'intersectBy', 'exceptBy'] as const) {
			expect(() => q[op](cmd as never, (u) => u.id), op).to.throw(/write-only queryable/)
		}
	})

	it('sequenceEqual rejects without executing the write (no toArray)', async () => {
		let runs = 0
		const cmd = new WriteOnlyQueryable<User>({
			runCount: async () => {
				runs++
				return 1
			},
			runRows: async () => {
				runs++
				return []
			},
		})
		let err: unknown = null
		try {
			await provider.from<User>('users').sequenceEqual(cmd as never)
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/write-only queryable/)
		expect(runs).to.equal(0)
	})

	it('client fallback rejects at composition: no SQL runs, write never executes', () => {
		let runs = 0
		const cmd = new WriteOnlyQueryable<User>({
			runCount: async () => {
				runs++
				return 1
			},
			runRows: async () => {
				runs++
				return []
			},
		})
		// union() composition itself throws synchronously — the deferred
		// client-fallback closure (which would await toRows) is never built.
		expect(() => provider.from<User>('users').union(cmd as never)).to.throw(/write-only queryable/)
		expect(runs).to.equal(0)
	})

	it('existing valid subquery inputs retain behavior', async () => {
		const active = provider.from<User>('users').where((u) => u.age > 20)
		const rows = await provider
			.from<User>('users')
			.union([{ id: 9, name: 'Zed', age: 50, department: 'HR' }])
			.toArray()
		expect(rows.map((r) => r.name)).to.include('Zed')
		expect(await active.count()).to.equal(4)
	})

	it('mergeFrom with a write-only queryable is rejected before any mutation', async () => {
		// The sqlite fixture cannot reach the pg-only SQL merge (dialect gate);
		// the source-driven write path is exercised here through mem under the
		// same guard contract, while the knex placement (first statement of
		// compileMergePlan, before SQL compilation) is covered by review.
		const { MemStore } = await import('@linq.ts/core/provide')
		let runs = 0
		const cmd = new WriteOnlyQueryable<{ id: number }>({
			runCount: async () => {
				runs++
				return 1
			},
			runRows: async () => {
				runs++
				return [{ id: 1 }]
			},
		})
		const target = MemStore.instance.from([{ id: 1 }])
		let err: unknown = null
		try {
			await MemStore.instance.execute(target, {
				kind: 'mergeFrom',
				source: cmd as never,
				match: (t, s) => t.id === s.id,
				whenMatched: () => ({}),
				whenNotMatched: (s) => ({ ...s }),
			})
		} catch (e) {
			err = e
		}
		expect((err as Error).message).to.match(/write-only queryable/)
		expect(runs).to.equal(0)
	})
})

describe('knex native table binding (3.1/3.3 sqlite)', () => {
	it('tables carry their handle/owner and sqlite returning preflight', async () => {
		const users = provider.table<User>('users')
		expect(users.handle).to.equal('users')
		expect(users.store).to.equal(provider)
		// sqlite dialect serves returning per the provider's own check.
		expect(users.supportsReturning()).to.equal(true)
	})

	it('rejects foreign targets without mutation', async () => {
		const { mem } = await import('@linq.ts/core')
		const foreign = mem.from([{ id: 1 }])
		const before = await provider.from<User>('users').count()
		try {
			await provider.execute(foreign as never, { kind: 'delete', match: { id: 1 } })
			expect.fail('expected foreign rejection')
		} catch (e) {
			expect(String((e as Error).message)).to.match(/another CUD executor/)
		}
		expect(await provider.from<User>('users').count()).to.equal(before)
	})
})
