/**
 * `mem-set` feature installer (`@linq.ts/core/mem-set`).
 *
 * Side-effect module: registers set-operation handlers behind the
 * parser-free registry. Importing it once enables `distinct`/`distinctBy`,
 * `union`/`unionBy`, `intersect`/`intersectBy`, `except`/`exceptBy` on both
 * memory flavors. Idempotent and order-independent.
 */
import { installMemFeature } from './mem-features'
import {
	runDistinct,
	runDistinctBy,
	runExcept,
	runExceptBy,
	runIntersect,
	runIntersectBy,
	runUnion,
	runUnionBy,
} from './mem-set-impl'

installMemFeature('mem-set', {
	'method:distinct': runDistinct as (...args: never[]) => unknown,
	'method:distinctBy': runDistinctBy as (...args: never[]) => unknown,
	'method:union': runUnion as (...args: never[]) => unknown,
	'method:unionBy': runUnionBy as (...args: never[]) => unknown,
	'method:intersect': runIntersect as (...args: never[]) => unknown,
	'method:intersectBy': runIntersectBy as (...args: never[]) => unknown,
	'method:except': runExcept as (...args: never[]) => unknown,
	'method:exceptBy': runExceptBy as (...args: never[]) => unknown,
	'array:distinct': runDistinct as (...args: never[]) => unknown,
	'array:distinctBy': ((upstream: Iterable<unknown>, op: { key: (entry: unknown) => unknown }) =>
		runDistinctBy(upstream, op.key)) as (...args: never[]) => unknown,
})
