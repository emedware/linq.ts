/** Registers complete local join and groupJoin methods; cross-provider joins remain separate. */
import { installMemFeature } from './mem-features'
import { queryGroupJoin, queryJoin } from './mem-join-methods'

installMemFeature('mem-join', {
	'method:join': queryJoin as (...args: never[]) => unknown,
	'method:groupJoin': queryGroupJoin as (...args: never[]) => unknown,
})
