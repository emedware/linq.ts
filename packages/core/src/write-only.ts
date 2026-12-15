import {
	aggregateTerminalMethods,
	bindMethod,
	elementTerminalMethods,
	groupJoinMethod,
	joinPairMethods,
	orderPagingMethods,
	selectManyMethod,
	sequenceMethods,
	setOpsMethods,
	whereSelectMethods,
	writeTailMethods,
} from './method-names'
import type { Predicate, Queryable } from './query'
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

const asyncStubs = [
	bindMethod,
	...whereSelectMethods,
	...elementTerminalMethods,
	...setOpsMethods,
	groupJoinMethod,
	...sequenceMethods,
	selectManyMethod,
	...orderPagingMethods,
	...joinPairMethods,
	...writeTailMethods,
	...aggregateTerminalMethods,
] as const

/**
 * Deferred write command implementing the public {@link Queryable} surface.
 *
 * Lifecycle: `idle` → (`running` + chosen mode) → `completed` | `failed`.
 * One instance executes at most once: the mode and pending promise are
 * installed synchronously at `count()`/`toArray()` time, so reentrant and
 * concurrent consumers join one execution. Success retains the affected count
 * and — in rows mode — detached snapshots; failures are retained and rethrown
 * without retry. Consuming the outcome never executes again; construct a new
 * instance for another intentional execution.
 *
 * Result modes: predicate-less `count()` selects count mode (no snapshots
 * captured — later `toArray()` rejects with a result-mode error, even across
 * completion). `toArray()` selects rows mode (snapshots cached; later `count()`
 * serves the cached length). Rows-mode consumers each receive a fresh deep
 * copy, so mutating a returned row cannot corrupt the retained cache or other
 * consumers' arrays. `then` delegates to predicate-less `count()`, so
 * `await cmd`, `Promise.resolve(cmd)`, async returns, and `Promise.all` all
 * share count-mode execution.
 *
 * All other `Queryable` members throw unsupported-operation errors without
 * consuming the instance or selecting a mode (see task 1.3).
 */
export class WriteOnlyQueryable<Entry> implements Queryable<Entry> {
	/** Capability marker (see {@link WRITE_ONLY_QUERYABLE}). */
	readonly [WRITE_ONLY_QUERYABLE] = true as const
	/** Type-only entry witness shared with queryables. */
	readonly entry?: Entry
	/** Opaque provider provenance for the owning root/executor. */
	readonly owner: object

	private state: 'idle' | 'running' | 'completed' | 'failed' = 'idle'
	private mode: WriteResultMode | null = null
	private pending: Promise<number | readonly Entry[]> | null = null
	private countResult: number | null = null
	private rowsResult: readonly Entry[] | null = null
	private failure: unknown = null

	/**
	 * Pending write options configured via `writeOptions()`.
	 * Read by the LQ executor when building the dispatched command; the
	 * source never applies them itself. Immutable once execution starts.
	 */
	readonly pendingWriteOptions: PendingWriteOptions = { options: null }

	constructor(
		private readonly executor: WriteExecutor<Entry>,
		options?: { owner?: object; pendingWriteOptions?: PendingWriteOptions }
	) {
		this.owner = options?.owner ?? {}
		if (options?.pendingWriteOptions) {
			// Share the box by reference: `writeOptions()` configures the
			// source in place and the LQ executor reads the same box at
			// dispatch. A snapshot would freeze options at construction.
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
		return throwWriteOnlyUnsupported(op, 'async')
	}

	private dispatch(mode: WriteResultMode): Promise<number | readonly Entry[]> {
		if (this.state === 'completed' || this.state === 'failed') {
			return this.reuse(mode)
		}
		if (this.state === 'running') {
			return this.joinPending(mode)
		}
		// idle → install synchronously before dispatching in a microtask,
		// so reentrant/concurrent consumers share one execution.
		this.state = 'running'
		this.mode = mode
		const run = mode === 'count' ? this.executor.runCount() : this.executor.runRows()
		this.pending = run.then(
			(result) => {
				if (mode === 'count') {
					this.countResult = result as number
				} else {
					// Detach on retain: executor-owned rows must not alias the cache.
					this.rowsResult = (result as readonly Entry[]).map(cloneSnapshot)
				}
				this.state = 'completed'
				return result
			},
			(err) => {
				this.failure = err
				this.state = 'failed'
				throw err
			}
		)
		return this.pending
	}

	private reuse(mode: WriteResultMode): Promise<number | readonly Entry[]> {
		if (this.state === 'failed') throw this.failure
		if (mode === 'count' && this.countResult !== null) return Promise.resolve(this.countResult)
		if (mode === 'rows' && this.rowsResult !== null) return Promise.resolve(this.rowsResult)
		if (mode === 'count' && this.rowsResult !== null) return Promise.resolve(this.rowsResult.length)
		throwRowsAfterCount()
	}

	private joinPending(mode: WriteResultMode): Promise<number | readonly Entry[]> {
		if (this.mode === 'count' && mode === 'rows') {
			return (this.pending as Promise<number>).then(() => {
				throwRowsAfterCount()
			})
		}
		if (this.mode === 'rows' && mode === 'count') {
			return (this.pending as Promise<readonly Entry[]>).then((rows) => rows.length)
		}
		return this.pending as Promise<number | readonly Entry[]>
	}

	/** Trigger (or share) count-mode execution. A predicate rejects — no filtering on writes. */
	count(predicate?: Predicate<Entry>): Promise<number> {
		if (predicate !== undefined) {
			throwWriteCountPredicate()
		}
		const out = this.dispatch('count')
		if (this.mode === 'rows' || (this.state !== 'running' && this.rowsResult !== null)) {
			return out.then((rows) => (typeof rows === 'number' ? rows : rows.length))
		}
		return out as Promise<number>
	}

	/** Trigger (or share) rows-mode execution. Each consumer gets a fresh deep copy. */
	toArray(): Promise<Entry[]> {
		const out = this.dispatch('rows')
		return out.then((rows) => {
			if (typeof rows === 'number') {
				throwRowsAfterCount()
			}
			// Detach on serve: caller mutation must not corrupt the cache.
			return (rows as readonly Entry[]).map(cloneSnapshot)
		})
	}

	/**
	 * `await cmd`, `Promise.resolve(cmd)`, async returns, and `Promise.all`
	 * all execute (once) as the affected count.
	 *
	 * Intentional thenable (see `noThenProperty` suppression rationale below).
	 */
	// biome-ignore lint/suspicious/noThenProperty: WriteOnlyQueryable is intentionally thenable — await-as-count is the specified result surface (spec: write-only-query-source "Awaitable write-only queryable").
	then<TResult1 = number, TResult2 = never>(
		onfulfilled?: ((value: number) => TResult1 | PromiseLike<TResult1>) | null,
		onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
	): Promise<TResult1 | TResult2> {
		return this.count().then(onfulfilled, onrejected)
	}

	// -- Unsupported Queryable members: throw without consuming or selecting a mode. --
	declare bind: Queryable<Entry>['bind']
	declare where: Queryable<Entry>['where']
	declare select: Queryable<Entry>['select']
	declare first: Queryable<Entry>['first']
	declare firstOrDefault: Queryable<Entry>['firstOrDefault']
	declare single: Queryable<Entry>['single']
	declare singleOrDefault: Queryable<Entry>['singleOrDefault']
	declare last: Queryable<Entry>['last']
	declare lastOrDefault: Queryable<Entry>['lastOrDefault']
	declare elementAt: Queryable<Entry>['elementAt']
	declare elementAtOrDefault: Queryable<Entry>['elementAtOrDefault']
	declare any: Queryable<Entry>['any']
	declare all: Queryable<Entry>['all']
	declare contains: Queryable<Entry>['contains']
	declare sequenceEqual: Queryable<Entry>['sequenceEqual']
	declare unionBy: Queryable<Entry>['unionBy']
	declare intersect: Queryable<Entry>['intersect']
	declare intersectBy: Queryable<Entry>['intersectBy']
	declare except: Queryable<Entry>['except']
	declare exceptBy: Queryable<Entry>['exceptBy']
	declare distinctBy: Queryable<Entry>['distinctBy']
	declare concat: Queryable<Entry>['concat']
	declare union: Queryable<Entry>['union']
	declare groupJoin: Queryable<Entry>['groupJoin']
	declare reverse: Queryable<Entry>['reverse']
	declare append: Queryable<Entry>['append']
	declare prepend: Queryable<Entry>['prepend']
	declare skipWhile: Queryable<Entry>['skipWhile']
	declare takeWhile: Queryable<Entry>['takeWhile']
	declare skipLast: Queryable<Entry>['skipLast']
	declare takeLast: Queryable<Entry>['takeLast']
	declare chunk: Queryable<Entry>['chunk']
	declare zip: Queryable<Entry>['zip']
	declare selectMany: Queryable<Entry>['selectMany']
	declare orderBy: Queryable<Entry>['orderBy']
	declare orderByDescending: Queryable<Entry>['orderByDescending']
	declare thenBy: Queryable<Entry>['thenBy']
	declare thenByDescending: Queryable<Entry>['thenByDescending']
	declare skip: Queryable<Entry>['skip']
	declare take: Queryable<Entry>['take']
	declare distinct: Queryable<Entry>['distinct']
	declare join: Queryable<Entry>['join']
	declare groupBy: Queryable<Entry>['groupBy']
	declare aggregateBy: Queryable<Entry>['aggregateBy']
	declare defaultIfEmpty: Queryable<Entry>['defaultIfEmpty']
	declare order: Queryable<Entry>['order']
	declare orderDescending: Queryable<Entry>['orderDescending']
	declare countBy: Queryable<Entry>['countBy']
	declare toDictionary: Queryable<Entry>['toDictionary']
	declare toLookup: Queryable<Entry>['toLookup']
	declare toHashSet: Queryable<Entry>['toHashSet']
	declare toList: Queryable<Entry>['toList']
	declare cast: Queryable<Entry>['cast']
	declare ofType: Queryable<Entry>['ofType']
	declare longCount: Queryable<Entry>['longCount']
	declare sum: Queryable<Entry>['sum']
	declare avg: Queryable<Entry>['avg']
	declare average: Queryable<Entry>['average']
	declare min: Queryable<Entry>['min']
	declare max: Queryable<Entry>['max']
	declare minBy: Queryable<Entry>['minBy']
	declare maxBy: Queryable<Entry>['maxBy']
	declare aggregate: Queryable<Entry>['aggregate']
	// Non-generator async-iterator member: must throw without executing.
	// (A `*` generator with no `yield` trips `useYield`; a plain async
	// method returning `never` keeps the throwing contract and stays
	// structurally compatible with `for await` protocol checks.)
	// biome-ignore lint/correctness/useYield: intentional never-yielding async-iterator — all write-only iteration must throw without executing.
	async *[Symbol.asyncIterator](): AsyncGenerator<Entry, void, void> {
		throw this.unsupported('async iteration')
	}
}

/**
 * Synchronous `writeOptions(source, options)` helper (task 3.2).
 *
 * Validates `source` is a pending write-only command and `options` carries
 * only supported fields, then configures the command in place and returns it
 * for chaining. Rejects read sources and configuration after execution starts.
 * Never executes. Unknown/unavailable fields reject via `normalizeWriteOptions`
 * or at dispatch when the provider reports them unsupported.
 */
export function writeOptions<Entry>(
	source: Queryable<Entry> | WriteOnlyQueryable<Entry>,
	options: WriteCommandOptions
): WriteOnlyQueryable<Entry> {
	if (!isWriteOnlyQueryable(source) || !(source instanceof WriteOnlyQueryable)) {
		throw new Error(
			`writeOptions() requires a pending write-only queryable ` +
				`(lq update/delete/insert result); read sources and completed shapes are not configurable.`
		)
	}
	source.configureWriteOptions(normalizeWriteOptions(options))
	return source
}

installUnsupportedStubs(WriteOnlyQueryable.prototype, asyncStubs)

export type {
	PendingWriteOptions,
	WriteCommandOptions,
	WriteExecutor,
	WriteResultMode,
} from './write-only-common'
export {
	assertReadableQueryable,
	cloneSnapshot,
	installUnsupportedStubs,
	isWriteOnlyQueryable,
	normalizeWriteOptions,
	throwRowsAfterCount,
	throwWriteCountPredicate,
	throwWriteOnlyUnsupported,
	WRITE_ONLY_QUERYABLE,
} from './write-only-common'
