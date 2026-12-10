import {
	queryAggregate,
	queryAverage,
	queryAvg,
	queryMax,
	queryMaxBy,
	queryMin,
	queryMinBy,
	querySum,
} from './mem-aggregate-methods'
/**
 * `mem-aggregate` feature installer (`@linq.ts/core/mem-aggregate`).
 *
 * Side-effect module: registers reduction handlers behind the parser-free
 * registry. Importing it once enables `sum`/`avg`/`average`/`min`/`max`/
 * `minBy`/`maxBy`/terminal `aggregate` on both memory flavors.
 * Idempotent and order-independent.
 */

import { installMemFeature } from './mem-features'

installMemFeature('mem-aggregate', {
	'method:sum': querySum as (...args: never[]) => unknown,
	'method:avg': queryAvg as (...args: never[]) => unknown,
	'method:average': queryAverage as (...args: never[]) => unknown,
	'method:min': queryMin as (...args: never[]) => unknown,
	'method:max': queryMax as (...args: never[]) => unknown,
	'method:minBy': queryMinBy as (...args: never[]) => unknown,
	'method:maxBy': queryMaxBy as (...args: never[]) => unknown,
	'method:aggregate': queryAggregate as (...args: never[]) => unknown,
})
