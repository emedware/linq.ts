import { expect } from 'chai'
import { MongoProvider } from '../src/index'
import { makeDb, makeProvider } from './helpers'

describe('mongodb: missing-to-null and scalar guards', () => {
	it('missing vs explicit null both satisfy isNull; raw preserves shape', async () => {
		const db = makeDb([
			{ id: 1, name: 'A', age: 20, dept: 'HR' },
			{ id: 2, name: 'B', age: 21, dept: 'IT', nickname: null },
		])
		const provider = makeProvider(db)
		const filtered = await provider
			.from<{ id: number; nickname?: string | null }>('users')
			.where((u) => u.nickname == null)
			.toArray()
		expect(filtered.map((r) => r.id).sort()).to.deep.equal([1, 2])
		const raw = await provider.from<Record<string, unknown>>('users').toArray()
		const r1 = raw.find((r) => r.id === 1) as Record<string, unknown>
		const r2 = raw.find((r) => r.id === 2) as Record<string, unknown>
		expect('nickname' in r1).to.equal(false)
		expect('nickname' in r2).to.equal(true)
		expect(r2.nickname).to.equal(null)
	})
	it('array in a declared numeric scalar reports a contextual type error', async () => {
		const db = makeDb([{ id: 1, name: 'A', age: [30], dept: 'HR' }])
		const provider = makeProvider(db)
		let err: Error | null = null
		try {
			await provider
				.from<{ age: number }>('users')
				.where((u) => u.age > 21)
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/scalar validation|scalar|type error/i)
	})
	it('positive number in a declared string field fails validation', async () => {
		const db = makeDb([{ id: 1, name: 42, age: 20, dept: 'HR' }])
		const provider = makeProvider(db)
		let err: Error | null = null
		try {
			await provider
				.from<{ name: string }>('users')
				.where((u) => u.name === 'x')
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/scalar validation/i)
	})
	it('positive number in a declared boolean field fails validation', async () => {
		const db = makeDb([{ id: 1, flag: 1 }])
		const provider = new MongoProvider(db as never, {
			schemas: { users: { id: { kind: 'number' }, flag: { kind: 'boolean' } } },
		})
		let err: Error | null = null
		try {
			await provider
				.from<{ id: number; flag: boolean }>('users')
				.where((u) => u.flag === true)
				.toArray()
		} catch (e) {
			err = e as Error
		}
		expect(err?.message).to.match(/scalar validation/i)
	})
	it('missing declared field normalizes in projections', async () => {
		const db = makeDb([{ id: 1, name: 'A', age: 20, dept: 'HR' }])
		const provider = makeProvider(db)
		const rows = await provider
			.from<{ id: number; nickname?: string | null }>('users')
			.select((u) => ({ id: u.id, nickname: u.nickname ?? 'none' }))
			.toArray()
		expect(rows).to.deep.equal([{ id: 1, nickname: 'none' }])
	})
	it('operators after a projection evaluate the projected shape', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const rows = await provider
			.from<{ age: number }>('users')
			.select((u) => ({ age: u.age }))
			.where((u) => u.age > 28)
			.toArray()
		expect(rows).to.deep.equal([{ age: 30 }, { age: 35 }])
	})
	it('consecutive projections compose through the latest shape', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const rows = await provider
			.from<{ age: number }>('users')
			.select((u) => ({ age: u.age }))
			.select((u) => ({ age: u.age }))
			.toArray()
		expect(rows).to.deep.equal([{ age: 25 }, { age: 30 }, { age: 35 }, { age: 28 }])
	})
})
