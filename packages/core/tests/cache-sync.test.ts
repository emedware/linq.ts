import { expect } from 'chai'
import {
	assertCursorFor,
	type CacheSyncStoreDescriptor,
	cacheSyncKeyString,
	decodeCacheSyncCursor,
	encodeCacheSyncCursor,
	keyOfRow,
	orderCacheSyncChanges,
	remapCacheSyncKeys,
	validateCacheSyncDescriptor,
	validateCacheSyncPushRequest,
} from '../src/cache-sync'

const descriptor: CacheSyncStoreDescriptor = {
	storeId: 'app',
	schemaGeneration: 'v1',
	tables: [
		{ table: 'parents', keyColumns: ['id'], generatedKeyColumn: 'id' },
		{
			table: 'children',
			keyColumns: ['id'],
			generatedKeyColumn: 'id',
			foreignKeys: [
				{ columns: ['parentId'], referencesTable: 'parents', referencesColumns: ['id'] },
			],
		},
		{ table: 'kv', keyColumns: ['ns', 'k'] },
	],
}
describe('core/cache-sync contracts (1.1)', () => {
	it('validates descriptors and rejects invalid input', () => {
		expect(() => validateCacheSyncDescriptor(descriptor)).to.not.throw()
		expect(() => validateCacheSyncDescriptor({ ...descriptor, tables: [] })).to.throw('non-empty')
		expect(() => validateCacheSyncDescriptor({ ...descriptor, schemaGeneration: '' })).to.throw(
			'schemaGeneration'
		)
		expect(() =>
			validateCacheSyncDescriptor({
				...descriptor,
				tables: [
					{ table: 'x', keyColumns: ['id'], generatedKeyColumn: 'id' },
					{ table: 'x', keyColumns: ['id'] },
				],
			})
		).to.throw('repeats table')
	})
	it('round-trips opaque cursors and scopes them', () => {
		const c = encodeCacheSyncCursor({
			storeId: 'app',
			schemaGeneration: 'v1',
			authGeneration: 'alice',
			retentionEpoch: 2,
			boundary: 42,
		})
		expect(c.startsWith('cs1.')).to.equal(true)
		expect(decodeCacheSyncCursor(c).boundary).to.equal(42)
		expect(() =>
			assertCursorFor(c, { storeId: 'other', schemaGeneration: 'v1', authGeneration: 'alice' })
		).to.throw('scoped to store')
		expect(() =>
			assertCursorFor(c, { storeId: 'app', schemaGeneration: 'v2', authGeneration: 'alice' })
		).to.throw('schema generation')
		expect(() =>
			assertCursorFor(c, { storeId: 'app', schemaGeneration: 'v1', authGeneration: 'bob' })
		).to.throw('authorization')
		expect(() => decodeCacheSyncCursor('nope')).to.throw('invalid')
		expect(() => decodeCacheSyncCursor('cs1.@@@')).to.throw('invalid')
	})
	it('derives composite keys and orders FK batches parent-first', () => {
		const kv = descriptor.tables[2]!
		expect(keyOfRow({ ns: 'a', k: 'b' }, kv)).to.deep.equal(['a', 'b'])
		expect(cacheSyncKeyString(['a', 'b'])).to.equal('["a","b"]')
		const ordered = orderCacheSyncChanges(
			[
				{ table: 'children', key: -2, op: 'insert', row: { id: -2, parentId: -1 } },
				{ table: 'parents', key: -1, op: 'insert', row: { id: -1 } },
			],
			descriptor
		)
		expect(ordered.map((c) => c.table)).to.deep.equal(['parents', 'children'])
		const deletes = orderCacheSyncChanges(
			[
				{ table: 'parents', key: 1, op: 'delete' },
				{ table: 'children', key: 2, op: 'delete' },
			],
			descriptor
		)
		expect(deletes.map((c) => c.table)).to.deep.equal(['children', 'parents'])
	})
	it('rejects FK cycles without deferrable constraints and accepts deferrable ones', () => {
		const cyclic: CacheSyncStoreDescriptor = {
			storeId: 's',
			schemaGeneration: 'v1',
			tables: [
				{
					table: 'a',
					keyColumns: ['id'],
					foreignKeys: [{ columns: ['bid'], referencesTable: 'b', referencesColumns: ['id'] }],
				},
				{
					table: 'b',
					keyColumns: ['id'],
					foreignKeys: [{ columns: ['aid'], referencesTable: 'a', referencesColumns: ['id'] }],
				},
			],
		}
		expect(() => orderCacheSyncChanges([], cyclic)).to.throw('cycle')
		const deferrable: CacheSyncStoreDescriptor = {
			...cyclic,
			tables: cyclic.tables.map((t) => ({
				...t,
				foreignKeys: t.foreignKeys?.map((f) => ({ ...f, deferrable: true })),
			})),
		}
		expect(() => orderCacheSyncChanges([], deferrable)).to.not.throw()
	})
	it('remaps temporary keys and FK references', () => {
		const row = remapCacheSyncKeys(
			{ id: -2, parentId: -1 },
			[
				{ table: 'parents', temporaryKey: -1, serverKey: 10 },
				{ table: 'children', temporaryKey: -2, serverKey: 20 },
			],
			descriptor,
			'children'
		)
		expect(row).to.deep.equal({ id: 20, parentId: 10 })
	})
	it('validates push requests', () => {
		expect(() =>
			validateCacheSyncPushRequest({ storeId: 'app', referenceCursor: null, changes: [] })
		).to.not.throw()
		expect(() =>
			validateCacheSyncPushRequest({ storeId: 'app', referenceCursor: 'bad', changes: [] })
		).to.throw('invalid cache-sync cursor')
		expect(() =>
			validateCacheSyncPushRequest({
				storeId: 'app',
				referenceCursor: null,
				changes: [{ table: 'parents', key: 1, op: 'update' }],
			})
		).to.throw('requires a row')
	})
})
