/**
 * Shared `Queryable` method-name blocks (internal, no runtime logic).
 *
 * Single source for the string lists spread across `write-only.ts`
 * (`asyncStubs`), `write-only-sync.ts` (`syncStubs`), `cross-join.ts`
 * (`stubMethods`), `table.ts` (`aQueryTableReadMethods`), `cud.ts`
 * (`SCOPED_COMBINATORS`) and `query.ts` (`syncExtrasMethods`).
 *
 * Shape rules:
 * - A single method is a plain string (`bindMethod`), used without spread.
 * - A run shared by several consumers is one array (`whereSelectMethods`),
 *   composed by spread — never a `.filter()` of another list (filtering
 *   keeps a runtime dependency on the filtered array and defeats treeshaking).
 * - A run that always travels together is folded into one combined block
 *   (`setOpsMethods`, `orderPagingMethods`, `syncOnlyMethods`,
 *   `writeTailMethods`), so each consumer composes ~10 pieces, not ~18.
 *
 * Pure strings, zero imports: the sync entry pulls only the blocks it
 * composes, the async entry pulls the rest. `sideEffects: false` drops the
 * unimported blocks per bundle.
 */

/** Singletons: plain strings, no spread. */
export const bindMethod = 'bind' as const
export const groupJoinMethod = 'groupJoin' as const
export const selectManyMethod = 'selectMany' as const
export const aggregateByMethod = 'aggregateBy' as const
export const defaultIfEmptyMethod = 'defaultIfEmpty' as const
export const countByMethod = 'countBy' as const
export const reverseMethod = 'reverse' as const
export const toArrayMethod = 'toArray' as const
export const countMethod = 'count' as const

/** Read entry: shared by async/sync stubs, table forwarding, scoped guard. */
export const whereSelectMethods = ['where', 'select'] as const

/** Element terminals: stubbed by write-only, forwarded by tables, run by cross-join. */
export const elementTerminalMethods = [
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
] as const

/** Keyed set-ops: `unionBy`/`intersect*`/`except*`/`distinctBy` run. */
export const setOpsByMethods = [
	'unionBy',
	'intersect',
	'intersectBy',
	'except',
	'exceptBy',
	'distinctBy',
] as const

/** Plain set-ops: `concat`/`union` run. */
export const setOpsPlainMethods = ['concat', 'union'] as const

/** All set-ops, keyed then plain (installation order is irrelevant, so the
 * two historical orders — `By,plain` in write-only/table, `plain,By` in
 * cross-join/scoped — unify here). */
export const setOpsMethods = [...setOpsByMethods, ...setOpsPlainMethods] as const

/** `orderBy` chain (4): contiguous in every list that carries it. */
export const orderDirectiveMethods = [
	'orderBy',
	'orderByDescending',
	'thenBy',
	'thenByDescending',
] as const

/** Paging: stubbed/forwarded/guarded, but run by cross-join. */
export const pagingMethods = ['skip', 'take', 'distinct'] as const

/** Ordering + paging always travel together (async/sync/table/scoped). */
export const orderPagingMethods = [...orderDirectiveMethods, ...pagingMethods] as const

/** `join` + `groupBy` pair: table `selectMany` slots between them. */
export const joinPairMethods = ['join', 'groupBy'] as const

/** Natural ordering on scalars. */
export const naturalOrderMethods = ['order', 'orderDescending'] as const

/** Client-side materializers: stubbed by write-only, forwarded by tables. */
export const materializerMethods = ['toDictionary', 'toLookup', 'toHashSet', 'toList'] as const

/** Projection guards: stubbed even by cross-join and the scoped guard. */
export const castMethods = ['cast', 'ofType'] as const

/** `orderBy` chain + natural order + join pair + `aggregateBy`: shared by
 * cross-join stubs and the scoped guard (whose remaining pieces differ). */
export const crossStubTailMethods = [
	...orderDirectiveMethods,
	...naturalOrderMethods,
	...joinPairMethods,
	aggregateByMethod,
] as const

/** Tail shared verbatim by async/sync/table stubs: `aggregateBy`,
 * `defaultIfEmpty`, natural order, `countBy`, materializers, casts. */
export const writeTailMethods = [
	aggregateByMethod,
	defaultIfEmptyMethod,
	...naturalOrderMethods,
	countByMethod,
	...materializerMethods,
	...castMethods,
] as const

/** Numeric/fold terminals: stubbed by write-only, forwarded by tables. */
export const aggregateTerminalMethods = [
	'longCount',
	'sum',
	'avg',
	'average',
	'min',
	'max',
	'minBy',
	'maxBy',
	'aggregate',
] as const

/** Sync-only cursor extras (8). */
export const syncOnlyMethods8 = [
	'append',
	'prepend',
	'skipWhile',
	'takeWhile',
	'skipLast',
	'takeLast',
	'chunk',
	'zip',
] as const

/** All sync-only methods: `reverse` + cursor extras (9). With
 * `selectManyMethod` this builds `syncExtrasMethods` (10) by construction. */
export const syncOnlyMethods = [reverseMethod, ...syncOnlyMethods8] as const

/** Async-view `MemTable` extras (9): sync cursor extras + `selectMany` —
 * same names as `syncExtrasMethods` minus `reverse`, async results. Kept
 * here (not filtered from `query.ts`) so `mem.ts` reads it from this leaf
 * without importing `query.ts`. */
export const memTableExtraMethods = [...syncOnlyMethods8, selectManyMethod] as const
