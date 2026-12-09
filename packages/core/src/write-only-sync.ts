import type { Predicate, SyncQueryable } from './query'
import {
	cloneSnapshot,
	installUnsupportedStubs,
	isWriteOnlyQueryable,
	normalizeWriteOptions,
	type PendingWriteOptions,
	throwRowsAfterCount,
	throwWriteCountPredicate,
	throwWriteOnlyUnsupported,
	WRITE_ONLY_QUERYABLE,
	type WriteCommandOptions,
	type WriteExecutor,
	type WriteResultMode,
} from './write-only-common'

const syncStubs = [
	'bind',
	'where',
	'select',
	'reverse',
	'append',
	'prepend',
	'skipWhile',
	'takeWhile',
	'skipLast',
	'takeLast',
	'chunk',
	'zip',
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
	'unionBy',
	'intersect',
	'intersectBy',
	'except',
	'exceptBy',
	'distinctBy',
	'concat',
	'union',
	'groupJoin',
	'orderBy',
	'orderByDescending',
	'thenBy',
	'thenByDescending',
	'skip',
	'take',
	'distinct',
	'join',
	'groupBy',
	'aggregateBy',
	'defaultIfEmpty',
	'order',
	'orderDescending',
	'countBy',
	'toDictionary',
	'toLookup',
	'toHashSet',
	'toList',
	'cast',
	'ofType',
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

/**
 * Synchronous counterpart of `WriteOnlyQueryable` implementing the
 * `SyncQueryable` surface with the same count/rows single-execution
 * state machine (mode selection, single execution, rows-then-count reuse,
 * count-then-rows rejection, failure retention). Only the effect edge
 * differs: terminals run the `WriteExecutor<Entry, false>` synchronously
 * instead of joining a promise. Sync sources are deliberately non-thenable.
 */
export class SyncWriteOnlyQueryable<Entry> implements Omit<SyncQueryable<Entry>, 'selectMany'> {
	/** Capability marker (see {@link WRITE_ONLY_QUERYABLE}). */
	readonly [WRITE_ONLY_QUERYABLE] = true as const
	/** Type-only entry witness shared with queryables. */
	readonly entry?: Entry
	/** Opaque provider provenance for the owning root/executor. */
	readonly owner: object
	private state: 'idle' | 'running' | 'completed' | 'failed' = 'idle'
	private countResult: number | null = null
	private rowsResult: readonly Entry[] | null = null
	private failure: unknown = null
	/**
	 * Pending write options configured via `writeOptions()`.
	 * Read by the sync executor when building the dispatched command; the
	 * source never applies them itself. Immutable once execution starts.
	 */
	readonly pendingWriteOptions: PendingWriteOptions = { options: null }
	constructor(
		private readonly executor: WriteExecutor<Entry, false>,
		options?: { owner?: object; pendingWriteOptions?: PendingWriteOptions }
	) {
		this.owner = options?.owner ?? {}
		if (options?.pendingWriteOptions) {
			;(this as { pendingWriteOptions: PendingWriteOptions }).pendingWriteOptions =
				options.pendingWriteOptions
		}
	}
	/** Whether a terminal has started (or finished) execution. */
	get hasStartedExecution(): boolean {
		return this.state !== 'idle'
	}
	/**
	 * Configure pending per-command options in place (see `writeOptions()`).
	 * Rejects after execution starts; merges shallowly over existing pending
	 * fields. Synchronous — never executes.
	 */
	configureWriteOptions(options: WriteCommandOptions): void {
		if (this.state !== 'idle') {
			throw new Error(`writeOptions() cannot configure a write command after execution starts.`)
		}
		const current = this.pendingWriteOptions.options ?? {}
		this.pendingWriteOptions.options = {
			...current,
			...options,
			...(options.extra !== undefined || current.extra !== undefined
				? { extra: { ...(current.extra ?? {}), ...(options.extra ?? {}) } }
				: {}),
		}
	}
	private unsupported(op: string): never {
		return throwWriteOnlyUnsupported(op, 'sync')
	}
	private dispatch(mode: WriteResultMode): number | readonly Entry[] {
		if (this.state === 'completed' || this.state === 'failed') return this.reuse(mode)
		// Sync execution is atomic: install the mode before running so reentrant
		// terminals reuse rather than re-execute.
		this.state = 'running'
		try {
			if (mode === 'count') {
				const result = this.executor.runCount()
				this.countResult = result as number
				this.state = 'completed'
				return result
			}
			const result = this.executor.runRows()
			// Detach on retain: executor-owned rows must not alias the cache.
			this.rowsResult = (result as readonly Entry[]).map(cloneSnapshot)
			this.state = 'completed'
			return result
		} catch (err) {
			this.failure = err
			this.state = 'failed'
			throw err
		}
	}
	private reuse(mode: WriteResultMode): number | readonly Entry[] {
		if (this.state === 'failed') throw this.failure
		if (mode === 'count' && this.countResult !== null) return this.countResult
		if (mode === 'rows' && this.rowsResult !== null) return this.rowsResult
		if (mode === 'count' && this.rowsResult !== null) return this.rowsResult.length
		throwRowsAfterCount()
	}
	/** Trigger (or share) count-mode execution. A predicate rejects — no filtering on writes. */
	count(predicate?: Predicate<Entry>): number {
		if (predicate !== undefined) {
			throwWriteCountPredicate()
		}
		const out = this.dispatch('count')
		if (typeof out === 'number') return out
		return (out as readonly Entry[]).length
	}
	/** Trigger (or share) rows-mode execution. Each consumer gets a fresh deep copy. */
	toArray(): Entry[] {
		const out = this.dispatch('rows')
		if (typeof out === 'number') {
			throwRowsAfterCount()
		}
		// Detach on serve: caller mutation must not corrupt the cache.
		return (out as readonly Entry[]).map(cloneSnapshot)
	}
	// -- Unsupported SyncQueryable members: throw without consuming or selecting a mode. --
	declare bind: SyncQueryable<Entry>['bind']
	declare where: SyncQueryable<Entry>['where']
	declare select: SyncQueryable<Entry>['select']
	declare reverse: SyncQueryable<Entry>['reverse']
	declare append: SyncQueryable<Entry>['append']
	declare prepend: SyncQueryable<Entry>['prepend']
	declare skipWhile: SyncQueryable<Entry>['skipWhile']
	declare takeWhile: SyncQueryable<Entry>['takeWhile']
	declare skipLast: SyncQueryable<Entry>['skipLast']
	declare takeLast: SyncQueryable<Entry>['takeLast']
	declare chunk: SyncQueryable<Entry>['chunk']
	declare zip: SyncQueryable<Entry>['zip']
	declare first: SyncQueryable<Entry>['first']
	declare firstOrDefault: SyncQueryable<Entry>['firstOrDefault']
	declare single: SyncQueryable<Entry>['single']
	declare singleOrDefault: SyncQueryable<Entry>['singleOrDefault']
	declare last: SyncQueryable<Entry>['last']
	declare lastOrDefault: SyncQueryable<Entry>['lastOrDefault']
	declare elementAt: SyncQueryable<Entry>['elementAt']
	declare elementAtOrDefault: SyncQueryable<Entry>['elementAtOrDefault']
	declare any: SyncQueryable<Entry>['any']
	declare all: SyncQueryable<Entry>['all']
	declare contains: SyncQueryable<Entry>['contains']
	declare sequenceEqual: SyncQueryable<Entry>['sequenceEqual']
	declare unionBy: SyncQueryable<Entry>['unionBy']
	declare intersect: SyncQueryable<Entry>['intersect']
	declare intersectBy: SyncQueryable<Entry>['intersectBy']
	declare except: SyncQueryable<Entry>['except']
	declare exceptBy: SyncQueryable<Entry>['exceptBy']
	declare distinctBy: SyncQueryable<Entry>['distinctBy']
	declare concat: SyncQueryable<Entry>['concat']
	declare union: SyncQueryable<Entry>['union']
	declare groupJoin: SyncQueryable<Entry>['groupJoin']
	declare orderBy: SyncQueryable<Entry>['orderBy']
	declare orderByDescending: SyncQueryable<Entry>['orderByDescending']
	declare thenBy: SyncQueryable<Entry>['thenBy']
	declare thenByDescending: SyncQueryable<Entry>['thenByDescending']
	declare skip: SyncQueryable<Entry>['skip']
	declare take: SyncQueryable<Entry>['take']
	declare distinct: SyncQueryable<Entry>['distinct']
	declare join: SyncQueryable<Entry>['join']
	declare groupBy: SyncQueryable<Entry>['groupBy']
	declare aggregateBy: SyncQueryable<Entry>['aggregateBy']
	declare defaultIfEmpty: SyncQueryable<Entry>['defaultIfEmpty']
	declare order: SyncQueryable<Entry>['order']
	declare orderDescending: SyncQueryable<Entry>['orderDescending']
	declare countBy: SyncQueryable<Entry>['countBy']
	declare toDictionary: SyncQueryable<Entry>['toDictionary']
	declare toLookup: SyncQueryable<Entry>['toLookup']
	declare toHashSet: SyncQueryable<Entry>['toHashSet']
	declare toList: SyncQueryable<Entry>['toList']
	declare cast: SyncQueryable<Entry>['cast']
	declare ofType: SyncQueryable<Entry>['ofType']
	declare longCount: SyncQueryable<Entry>['longCount']
	declare sum: SyncQueryable<Entry>['sum']
	declare avg: SyncQueryable<Entry>['avg']
	declare average: SyncQueryable<Entry>['average']
	declare min: SyncQueryable<Entry>['min']
	declare max: SyncQueryable<Entry>['max']
	declare minBy: SyncQueryable<Entry>['minBy']
	declare maxBy: SyncQueryable<Entry>['maxBy']
	declare aggregate: SyncQueryable<Entry>['aggregate'];
	// Non-generator sync-iterator member: must throw without executing.
	// biome-ignore lint/correctness/useYield: intentional never-yielding iterator — all write-only iteration must throw without executing.
	*[Symbol.iterator](): Generator<Entry, void, void> {
		throw this.unsupported('iteration')
	}
}

installUnsupportedStubs(SyncWriteOnlyQueryable.prototype, syncStubs)

/**
 * Synchronous `writeOptions(source, options)` helper.
 *
 * Validates `source` is a pending sync write-only command and `options`
 * carries only supported fields, then configures the command in place and
 * returns it for chaining. Rejects read sources and configuration after
 * execution starts. Never executes. Shares `normalizeWriteOptions` and the
 * `PendingWriteOptions` box with the async helper — no duplicated validation.
 */
export function writeOptionsSync<Entry>(
	source: SyncQueryable<Entry> | SyncWriteOnlyQueryable<Entry>,
	options: WriteCommandOptions
): SyncWriteOnlyQueryable<Entry> {
	if (!isWriteOnlyQueryable(source) || !(source instanceof SyncWriteOnlyQueryable)) {
		throw new Error(
			`writeOptions() requires a pending write-only queryable ` +
				`(sync update/delete/insert result); read sources and completed shapes are not configurable.`
		)
	}
	source.configureWriteOptions(normalizeWriteOptions(options))
	return source
}

export type {
	PendingWriteOptions,
	WriteCommandOptions,
	WriteExecutor,
	WriteResultMode,
} from './write-only-common'
export {
	cloneSnapshot,
	installUnsupportedStubs,
	isWriteOnlyQueryable,
	normalizeWriteOptions,
	throwRowsAfterCount,
	throwWriteCountPredicate,
	throwWriteOnlyUnsupported,
	WRITE_ONLY_QUERYABLE,
} from './write-only-common'
