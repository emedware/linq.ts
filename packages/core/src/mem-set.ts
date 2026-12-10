/** Registers complete keyed/plain set methods and distinct kernels for both memory query flavors. */
import { installMemFeature } from './mem-features'
import { runDistinct, runDistinctBy } from './mem-set-impl'
import {
	queryDistinct,
	queryDistinctBy,
	queryExcept,
	queryExceptBy,
	queryIntersect,
	queryIntersectBy,
	queryUnion,
	queryUnionBy,
} from './mem-set-methods'

installMemFeature('mem-set', {
	'method:distinct': queryDistinct as (...args: never[]) => unknown,
	'method:distinctBy': queryDistinctBy as (...args: never[]) => unknown,
	'method:union': queryUnion as (...args: never[]) => unknown,
	'method:unionBy': queryUnionBy as (...args: never[]) => unknown,
	'method:intersect': queryIntersect as (...args: never[]) => unknown,
	'method:intersectBy': queryIntersectBy as (...args: never[]) => unknown,
	'method:except': queryExcept as (...args: never[]) => unknown,
	'method:exceptBy': queryExceptBy as (...args: never[]) => unknown,
	'array:distinct': runDistinct as (...args: never[]) => unknown,
	'array:distinctBy': ((upstream: Iterable<unknown>, op: { key: (entry: unknown) => unknown }) =>
		runDistinctBy(upstream, op.key)) as (...args: never[]) => unknown,
})
