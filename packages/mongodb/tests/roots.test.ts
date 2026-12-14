import { expect } from 'chai'
import { FakeDb } from '../src/fake'
import type { MongoQueryable } from '../src/index'
import { MongoProvider } from '../src/index'
import { makeDb, makeProvider, SCHEMA } from './helpers'

describe('mongodb: deferred read-only collection roots', () => {
	it('composition sends no commands; terminals each perform a fresh read', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const q = provider.from<{ id: number; name: string }>('users').where((u) => u.id > 1)
		expect(db.seen).to.have.length(0)
		const a = await q.toArray()
		expect(db.seen).to.have.length(1)
		const b = await q.toArray()
		expect(db.seen).to.have.length(2)
		expect(a.map((r) => (r as { id: number }).id)).to.deep.equal([2, 3, 4])
		expect(b.map((r) => (r as { id: number }).id)).to.deep.equal([2, 3, 4])
	})
	it('undeclared path fails before I/O', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		let err: Error | null = null
		try {
			await provider
				.from<Record<string, unknown>>('users')
				.where((u) => (u as { nope: number }).nope > 1)
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.contain('is not declared in the scalar schema')
		expect(db.seen).to.have.length(0)
	})
	it('excludes writes and transactions', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		expect(() => (provider as unknown as { table: unknown }).table).to.not.throw()
		await provider.beginTransaction().then(
			() => {
				throw new Error('should reject')
			},
			(e) => expect(String(e)).to.contain('read-only')
		)
		await provider.beginScopedTransaction([]).then(
			() => {
				throw new Error('should reject')
			},
			(e) => expect(String(e)).to.contain('read-only')
		)
	})
	it('empty() returns no rows without commands', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const rows = await provider.empty<{ id: number }>().toArray()
		expect(rows).to.deep.equal([])
		expect(db.seen).to.have.length(0)
	})
	it('empty schema collection still serves raw reads', async () => {
		const db = new FakeDb({ misc: [{ a: 1 }, { a: 2 }] })
		const provider = new MongoProvider(db as never, {})
		const rows = await provider.from<{ a: number }>('misc').toArray()
		expect(rows).to.have.length(2)
	})
	it('inspection performs no I/O and exposes no credentials', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const q = provider
			.from('users')
			.where((u: { age: number }) => u.age > 21)
			.take(2) as unknown as MongoQueryable<{ age: number }>
		const plan = q.toPipeline()
		expect(plan.collection).to.equal('users')
		expect(db.seen).to.have.length(0)
		const json = JSON.stringify(plan)
		expect(json).to.not.contain('mongodb://')
		void SCHEMA
	})
})
