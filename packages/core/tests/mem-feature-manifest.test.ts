import { expect } from 'chai'
import {
	MEM_FEATURES,
	MEM_UMBRELLA,
	memFeatureSpecifier,
	missingReadFeatureError,
	missingWriteFeatureError,
	OPTIONAL_READ_OPERATIONS,
	READ_OPERATION_FEATURE,
	WRITE_COMMAND_FEATURE,
} from '../src/mem-features'
import * as methodNames from '../src/method-names'

/**
 * Task 1.2: the ownership manifest accounts for every current memory query
 * method, command kind, and transaction entry — nothing unowned, no
 * base-API method captured by the manifest.
 *
 * Base API (design.md): factories `from`/`range`/`repeat`/`empty`,
 * iteration, `where`, `select`, `selectMany`, `skip`, `take`, `bind`,
 * element-access terminals, `any`/`all`/`contains`/`sequenceEqual`,
 * `count`/`longCount`, `toArray`/`toList`/`toDictionary`/`toHashSet`,
 * `cast`/`ofType`. Table verb signatures + small dispatch/error stubs.
 */
const BASE_READ_METHODS = new Set([
	'where',
	'select',
	'selectMany',
	'skip',
	'take',
	'bind',
	'first',
	'firstOrDefault',
	'single',
	'singleOrDefault',
	'last',
	'lastOrDefault',
	'elementAt',
	'elementAtOrDefault',
	'any',
	'all',
	'contains',
	'sequenceEqual',
	'count',
	'longCount',
	'toArray',
	'toList',
	'toDictionary',
	'toHashSet',
	'cast',
	'ofType',
])

describe('mem feature manifest completeness (1.2)', () => {
	it('covers all 39 optional read operations across 6 read features', () => {
		expect(OPTIONAL_READ_OPERATIONS).to.have.length(39)
		expect(new Set(OPTIONAL_READ_OPERATIONS).size).to.equal(OPTIONAL_READ_OPERATIONS.length)
		for (const op of OPTIONAL_READ_OPERATIONS) {
			expect(READ_OPERATION_FEATURE[op], op).to.be.a('string')
		}
	})

	it('every method-names read list is either base or manifest-owned', () => {
		const readLists: readonly (readonly string[])[] = [
			methodNames.whereSelectMethods,
			methodNames.elementTerminalMethods,
			methodNames.setOpsMethods,
			methodNames.orderPagingMethods,
			methodNames.joinPairMethods,
			methodNames.naturalOrderMethods,
			methodNames.materializerMethods,
			methodNames.castMethods,
			methodNames.aggregateTerminalMethods,
			methodNames.syncOnlyMethods,
			methodNames.crossStubTailMethods,
			methodNames.writeTailMethods,
		]
		const owned = new Set<string>(OPTIONAL_READ_OPERATIONS)
		const unaccounted = new Set<string>()
		for (const list of readLists) {
			for (const name of list) {
				// groupJoinMethod/selectManyMethod/aggregateByMethod/defaultIfEmptyMethod/
				// countByMethod/reverseMethod are singleton blocks; the loop covers them
				// through the composed lists above.
				if (owned.has(name)) continue
				if (BASE_READ_METHODS.has(name)) continue
				// Traversal helpers (bind is base; selectMany is base per design).
				if (name === 'bind' || name === 'selectMany') continue
				unaccounted.add(name)
			}
		}
		// Every composed name must resolve somewhere; singletons are covered
		// explicitly below.
		for (const singleton of [
			methodNames.bindMethod,
			methodNames.groupJoinMethod,
			methodNames.selectManyMethod,
			methodNames.aggregateByMethod,
			methodNames.defaultIfEmptyMethod,
			methodNames.countByMethod,
			methodNames.reverseMethod,
			methodNames.toArrayMethod,
			methodNames.countMethod,
		]) {
			if (!owned.has(singleton as string) && !BASE_READ_METHODS.has(singleton as string)) {
				unaccounted.add(singleton as string)
			}
		}
		expect([...unaccounted], `unowned read methods: ${[...unaccounted]}`).to.deep.equal([])
	})

	it('no base-API method is captured by the optional manifest', () => {
		for (const base of BASE_READ_METHODS) {
			expect(
				(OPTIONAL_READ_OPERATIONS as readonly string[]).includes(base),
				`base method ${base} must stay unowned`
			).to.equal(false)
		}
	})

	it('covers all six write command kinds incl. deleteFrom -> mem-merge', () => {
		expect(WRITE_COMMAND_FEATURE).to.deep.equal({
			insert: 'mem-insert',
			update: 'mem-update',
			delete: 'mem-delete',
			upsert: 'mem-merge',
			mergeFrom: 'mem-merge',
			deleteFrom: 'mem-merge',
		})
	})

	it('transaction capability is owned by mem-transaction', () => {
		expect(MEM_FEATURES).to.include('mem-transaction')
		expect(MEM_UMBRELLA).to.equal('@linq.ts/core/mem')
		for (const feature of MEM_FEATURES) {
			expect(memFeatureSpecifier(feature)).to.equal(`@linq.ts/core/${feature}`)
		}
	})

	it('missing-feature errors name the operation and exact import', () => {
		const orderErr = missingReadFeatureError('orderBy')
		expect(orderErr.message).to.include('orderBy')
		expect(orderErr.message).to.include("import '@linq.ts/core/mem-order'")
		const deleteFromErr = missingWriteFeatureError('deleteFrom', 'deleteFrom')
		expect(deleteFromErr.message).to.include('mem-merge')
		expect(deleteFromErr.message).to.not.include('mem-delete')
	})
})
