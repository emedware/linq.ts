/**
 * `mem-group` feature installer (`@linq.ts/core/mem-group`).
 *
 * Side-effect module: registers grouping handlers behind the parser-free
 * registry. Importing it once enables `groupBy`/`countBy`/`aggregateBy`/
 * `toLookup` on both memory flavors. Idempotent and order-independent.
 */
import { installMemFeature } from './mem-features'
import { runAggregateBy, runGroupBy, runToLookup } from './mem-group-impl'

installMemFeature('mem-group', {
	'method:groupBy': runGroupBy as (...args: never[]) => unknown,
	'method:countBy': runGroupBy as (...args: never[]) => unknown,
	'method:aggregateBy': runAggregateBy as (...args: never[]) => unknown,
	'method:toLookup': runToLookup as (...args: never[]) => unknown,
})
