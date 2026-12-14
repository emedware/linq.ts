import { expect } from 'chai'
import { MongoProvider } from '../src/index'
import { makeDb, makeProvider, type User } from './helpers'

describe('mongodb: BSON fidelity and numeric conversion', () => {
	it('raw documents preserve driver-native values without JSON round-trip', async () => {
		const oid = { _bsontype: 'ObjectId', id: 'abc' }
		const when = new Date('2024-01-01T00:00:00Z')
		const db = makeDb([{ id: 1, name: 'A', age: 20, dept: 'HR', oid, when }])
		const provider = makeProvider(db)
		const rows = await provider.from<Record<string, unknown>>('users').toArray()
		expect(rows[0].oid).to.equal(oid)
		expect(rows[0].when).to.equal(when)
	})
	it('unsafe numeric terminal conversion rejects instead of rounding', async () => {
		const big = { _bsontype: 'Long', toNumber: () => 2 ** 60 }
		const db = makeDb([{ id: 1, name: 'A', age: 20, dept: 'HR', big }])
		const provider = new MongoProvider(db as never, {
			schemas: { users: { big: { kind: 'number' } } },
		})
		let err: Error | null = null
		let got: number | null = null
		try {
			got = await provider.from<{ big: number }>('users').max((u) => u.big)
		} catch (e) {
			err = e as Error
		}
		// The fake preserves BSON-ish objects verbatim (no driver Long decode),
		// so the terminal sees an object it cannot convert: either a conversion
		// error or the fallback path must signal it — never silent rounding.
		if (got !== null) {
			throw new Error(`expected unsafe conversion to reject, got ${got}`)
		}
		expect(err?.message).to.match(
			/cannot be safely represented|conversion|scalar|type error|Failed to parse/i
		)
	})
	it('explicit optional codecs apply post-read without changing semantics', async () => {
		const db = makeDb([{ id: 1, name: 'A', age: 20, dept: 'HR' }])
		const provider = new MongoProvider(db as never, {
			schemas: {
				users: {
					id: { kind: 'number' },
					name: { kind: 'string' },
					age: { kind: 'number' },
					dept: { kind: 'string' },
				},
			},
			codecs: { name: (raw) => `<<${raw}>>` },
		})
		const rows = await provider
			.from<{ name: string }>('users')
			.select((u) => u.name)
			.toArray()
		void rows
		const raw = await provider.from<{ id: number; name: string }>('users').toArray()
		expect(raw[0].name).to.equal('<<A>>')
		// Semantics unchanged: filtering still matches the stored value.
		const filtered = await provider
			.from<{ name: string }>('users')
			.where((u) => u.name === 'A')
			.toArray()
		expect(filtered).to.have.length(1)
	})
	it('filtered document reads expose no normalization or guard fields', async () => {
		const db = makeDb()
		const provider = makeProvider(db)
		const rows = await provider
			.from<User>('users')
			.where((u) => u.age > 28)
			.toArray()
		expect(rows).to.deep.equal([
			{ id: 2, name: 'Bob', age: 30, dept: 'IT' },
			{ id: 3, name: 'Charlie', age: 35, dept: 'HR' },
		])
		for (const row of rows as unknown as Record<string, unknown>[]) {
			for (const key of Object.keys(row)) {
				expect(key.startsWith('__n_') || key.startsWith('__g_'), `leaked ${key}`).to.equal(false)
			}
		}
	})
})
