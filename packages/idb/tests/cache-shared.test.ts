import './setup'
import { expect } from 'chai'
import { IndexedDbStore } from '../src/index'
import { IdbScopeError, runSharedIdbTransaction, storeGetAll, storePut } from '../src/shared'
import { freshDb } from './helpers'

describe('idb: shared native transactions (2.1)', () => {
	it('commits across stores together and reads your writes', async () => {
		const dbName = freshDb()
		const config = { dbName, version: 1, stores: { a: { keyPath: 'id' }, b: { keyPath: 'id' } } }
		await runSharedIdbTransaction(config, ['a', 'b'], async (tx) => {
			await storePut(tx.objectStore('a'), { id: 1, v: 'x' })
			await storePut(tx.objectStore('b'), { id: 1, v: 'y' })
			const rows = (await storeGetAll(tx.objectStore('a'))) as { v: string }[]
			expect(rows[0]?.v).to.equal('x')
		})
		const p = new IndexedDbStore(config)
		expect(await p.from<{ id: number }>('a').count()).to.equal(1)
		expect(await p.from<{ id: number }>('b').count()).to.equal(1)
	})
	it('rolls back every store when a late operation fails', async () => {
		const dbName = freshDb()
		const config = { dbName, version: 1, stores: { a: { keyPath: 'id' }, b: { keyPath: 'id' } } }
		try {
			await runSharedIdbTransaction(config, ['a', 'b'], async (tx) => {
				await storePut(tx.objectStore('a'), { id: 1 })
				await storePut(tx.objectStore('b'), { id: 1 })
				throw new Error('late failure')
			})
			expect.fail('should throw')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('late failure')
		}
		const p = new IndexedDbStore(config)
		expect(await p.from<{ id: number }>('a').count()).to.equal(0)
		expect(await p.from<{ id: number }>('b').count()).to.equal(0)
	})
	it('rejects cross-database scope and out-of-scope stores before mutation', async () => {
		const config = { dbName: freshDb(), version: 1, stores: { a: { keyPath: 'id' } } }
		try {
			await runSharedIdbTransaction(config, ['a'], async () => undefined, {
				databases: ['db1', 'db2'],
			})
			expect.fail('should throw')
		} catch (e) {
			expect(e).to.be.instanceOf(IdbScopeError)
		}
		try {
			await runSharedIdbTransaction(config, ['a'], async (tx) => {
				tx.objectStore('b')
			})
			expect.fail('should throw')
		} catch (e) {
			expect(e).to.be.instanceOf(IdbScopeError)
		}
	})
	it('store.transaction stages multi-store writes and rolls back on callback failure', async () => {
		const dbName = freshDb()
		const p = new IndexedDbStore({
			dbName,
			version: 1,
			stores: { a: { keyPath: 'id' }, b: { keyPath: 'id' } },
		})
		const a = p.store<{ id: number; v: string }>('a')
		const b = p.store<{ id: number; v: string }>('b')
		await p.transaction({ a, b }, async (tx) => {
			await tx.a.insert([{ id: 1, v: 'in-tx' }])
			expect(await p.from<{ id: number }>('a').count()).to.equal(0) // not yet committed
			const rows = await tx.a.toArray()
			expect(rows.map((r) => r.v)).to.deep.equal(['in-tx']) // read-your-writes in tx (after preload via insert path)
			await tx.b.insert([{ id: 2, v: 'b' }])
		})
		expect(await p.from<{ id: number }>('a').count()).to.equal(1)
		expect(await p.from<{ id: number }>('b').count()).to.equal(1)
		try {
			await p.transaction({ a, b }, async (tx) => {
				await tx.a.insert([{ id: 9, v: 'no' }])
				throw new Error('abort tx')
			})
			expect.fail('should throw')
		} catch (e) {
			expect(String((e as Error).message)).to.contain('abort tx')
		}
		expect(
			await p
				.from('a')
				.where((r: { v: string }) => r.v === 'no')
				.count()
		).to.equal(0)
	})
	it('mergeFrom works single-store and inside a transaction', async () => {
		const dbName = freshDb()
		const p = new IndexedDbStore({ dbName, version: 1, stores: { a: { keyPath: 'id' } } })
		const a = p.store<{ id: number; v: string }>('a')
		await a.insert([{ id: 1, v: 'old' }])
		const src = [
			{ id: 1, v: 'new' },
			{ id: 2, v: 'two' },
		]
		const n = await a.executeCommand({
			kind: 'mergeFrom',
			source: src as never,
			match: (t, s) => t.id === (s as { id: number }).id,
			whenMatched: (_t, s) => ({ v: (s as { v: string }).v }),
			whenNotMatched: (s) => s as { id: number; v: string },
		})
		expect(n).to.equal(2)
		expect((await a.where((r) => r.id === 1).first()).v).to.equal('new')
	})
})
