/** Registers complete ordering methods and sort kernels for both memory query flavors. */
import { installMemFeature } from './mem-features'
import { runOrder } from './mem-order-impl'
import {
	queryOrder,
	queryOrderBy,
	queryOrderByDescending,
	queryOrderDescending,
	queryThenBy,
	queryThenByDescending,
} from './mem-order-methods'

installMemFeature('mem-order', {
	'method:orderBy': queryOrderBy as (...args: never[]) => unknown,
	'method:orderByDescending': queryOrderByDescending as (...args: never[]) => unknown,
	'method:thenBy': queryThenBy as (...args: never[]) => unknown,
	'method:thenByDescending': queryThenByDescending as (...args: never[]) => unknown,
	'method:order': queryOrder as (...args: never[]) => unknown,
	'method:orderDescending': queryOrderDescending as (...args: never[]) => unknown,
	'array:order': runOrder as (...args: never[]) => unknown,
})
