import { expect } from 'chai'
import { MemStore } from '../src/mem'
import type { Queryable, SyncQueryable } from '../src/query'
import { from as syncFrom } from '../src/sync'
import { type ObservedQuery, type SyncObservedQuery, watch } from '../src/watch'

interface Row {
	id: number
	name: string
}

describe('watch entry types', () => {
	it('compiles sync, async and keyed observed handles and rejects chaining/writes/read()', async () => {
		const rows: Row[] = [{ id: 1, name: 'a' }]
		const syncView: SyncQueryable<Row> = syncFrom(rows)
		const asyncView: Queryable<Row> = MemStore.instance.from(rows)

		const syncObs: SyncObservedQuery<Row> = watch(syncView)
		const asyncObs: ObservedQuery<Row> = watch(asyncView)
		const keyed = watch(syncView, { key: (r) => r.id })
		const syncRows: Row[] = syncObs.toArray()
		expect(syncRows).to.deep.equal(rows)
		const asyncRows: Row[] = await asyncObs.toArray()
		expect(asyncRows).to.deep.equal(rows)
		const diff = keyed.changes()
		expect(diff.changed).to.equal(true)
		expect(diff.added).to.deep.equal(rows)
		// Key selector must return string or number.
		// @ts-expect-error boolean keys are rejected by the key option type
		const invalidKey = watch(syncView, { key: (r) => r.id > 0 })
		invalidKey.dispose()

		// Observed handles intentionally expose no query chaining, writes or read().
		// @ts-expect-error no composition
		expect(syncObs.where).to.equal(undefined)
		// @ts-expect-error no read() alias
		expect(syncObs.read).to.equal(undefined)
		// @ts-expect-error no write surface
		expect(asyncObs.insert).to.equal(undefined)
		// @ts-expect-error no composition
		expect(asyncObs.select).to.equal(undefined)

		// Ordinary Queryable implementations still compile unchanged.
		const ordinary: Queryable<Row> = asyncView
		const ordinarySync: SyncQueryable<Row> = syncView
		expect(typeof ordinary.toArray).to.equal('function')
		expect(typeof ordinarySync.toArray).to.equal('function')
	})
})
