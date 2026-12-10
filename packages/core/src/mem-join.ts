/**
 * `mem-join` feature installer (`@linq.ts/core/mem-join`).
 *
 * Side-effect module: registers local join/groupJoin handlers behind the
 * parser-free registry. Importing it once enables `join`/`groupJoin` on
 * both memory flavors. Cross-provider joins stay on the `join-across`
 * runner. Idempotent and order-independent.
 */
import { installMemFeature } from './mem-features'
import { runGroupJoin, runJoin } from './mem-join-impl'

installMemFeature('mem-join', {
	'method:join': runJoin as (...args: never[]) => unknown,
	'method:groupJoin': runGroupJoin as (...args: never[]) => unknown,
})
