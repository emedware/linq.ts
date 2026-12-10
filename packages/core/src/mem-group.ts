/** Registers complete grouping methods, including group views and binding snapshots. */
import { installMemFeature } from './mem-features'
import { queryAggregateBy, queryCountBy, queryGroupBy, queryToLookup } from './mem-group-methods'

installMemFeature('mem-group', {
	'method:groupBy': queryGroupBy as (...args: never[]) => unknown,
	'method:countBy': queryCountBy as (...args: never[]) => unknown,
	'method:aggregateBy': queryAggregateBy as (...args: never[]) => unknown,
	'method:toLookup': queryToLookup as (...args: never[]) => unknown,
})
