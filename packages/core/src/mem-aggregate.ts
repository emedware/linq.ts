/**
 * `mem-aggregate` feature installer (`@linq.ts/core/mem-aggregate`).
 *
 * Side-effect module: registers reduction handlers behind the parser-free
 * registry. Importing it once enables `sum`/`avg`/`average`/`min`/`max`/
 * `minBy`/`maxBy`/terminal `aggregate` on both memory flavors.
 * Idempotent and order-independent.
 */

import {
	runAggregate,
	runAvg,
	runMax,
	runMaxBy,
	runMin,
	runMinBy,
	runSum,
} from './mem-aggregate-impl'
import { installMemFeature } from './mem-features'

installMemFeature('mem-aggregate', {
	'method:sum': runSum as (...args: never[]) => unknown,
	'method:avg': runAvg as (...args: never[]) => unknown,
	'method:average': runAvg as (...args: never[]) => unknown,
	'method:min': runMin as (...args: never[]) => unknown,
	'method:max': runMax as (...args: never[]) => unknown,
	'method:minBy': runMinBy as (...args: never[]) => unknown,
	'method:maxBy': runMaxBy as (...args: never[]) => unknown,
	'method:aggregate': runAggregate as (...args: never[]) => unknown,
})
