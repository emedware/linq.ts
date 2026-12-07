import type { Await, QuerySource, SyncQuerySource } from './query'

/** Shared handle/owner core for writable roots, flavored by `Async` at the alias level. */
export interface BaseWriteTarget<Handle = unknown, Async extends boolean = true> {
	readonly handle: Handle
	/** Owning executor: tables are bound to the store that executes their writes. */
	readonly owner: AExecutor<Handle, Async>
}

/**
 * A root the provider can write to. Derived queries remain read-only — only the
 * mutable root returned by a provider's `from()` carries the `handle`.
 *
 * Flavor-selected: `Async=true` (default) extends the async `QuerySource`;
 * `Async=false` extends the sync `SyncQuerySource` with zero behavioral drift.
 */
export type WriteTarget<
	Entry extends object,
	Handle = unknown,
	Async extends boolean = true,
> = Async extends true
	? BaseWriteTarget<Handle, Async> & QuerySource<Entry>
	: BaseWriteTarget<Handle, Async> & SyncQuerySource<Entry>

/**
 * Row selector for `update`/`delete`/`upsert`.
 *
 * Object fields are AND-matched (`undefined` ignored, `null` matches only null,
 * otherwise `stableKey` equality). A predicate can express computed conditions.
 */
export type Match<Entry> = Partial<Entry> | ((entry: Entry) => boolean)
/**
 * Row changes for `update`/`upsert`/`mergeFrom`.
 *
 * Object fields are written directly (`undefined` fields never overwrite). A function
 * computes a patch from each current row (receives a clone).
 */
export type Patch<Entry> = Partial<Entry> | ((current: Entry) => Partial<Entry>)

/** Source-driven write sources accept either query flavor; sync runners reject async inputs before mutation. */
export type WriteCommandSource<Source = any> = QuerySource<Source> | SyncQuerySource<Source>

/** Write command, flavor-agnostic: both sync and async executors accept the same shape. */
export type WriteCommand<Target extends object, Source = any> =
	| { readonly kind: 'insert'; readonly rows: readonly Target[] }
	| {
			readonly kind: 'update'
			readonly match: Match<Target>
			readonly patch: Patch<Target>
			readonly expected?: 'one'
			readonly allowFullTable?: boolean
	  }
	| {
			readonly kind: 'delete'
			readonly match: Match<Target>
			readonly expected?: 'one'
			readonly allowFullTable?: boolean
	  }
	| {
			readonly kind: 'deleteFrom'
			readonly source: WriteCommandSource<Source>
			readonly match: (target: Target, source: Source) => boolean
			readonly expected?: 'one'
			readonly allowFullTable?: boolean
	  }
	| {
			readonly kind: 'upsert'
			readonly match: Match<Target>
			readonly insert: Target
			readonly patch: Patch<Target>
	  }
	| {
			readonly kind: 'mergeFrom'
			readonly source: WriteCommandSource<Source>
			readonly match: (target: Target, source: Source) => boolean
			readonly whenMatched: (target: Target, source: Source) => Partial<Target>
			readonly whenNotMatched?: (source: Source) => Target
	  }
	| {
			readonly kind: 'mergeFrom'
			readonly source: WriteCommandSource<Source>
			readonly match: (target: Target, source: Source) => boolean
			readonly whenMatched?: (target: Target, source: Source) => Partial<Target>
			readonly whenNotMatched: (source: Source) => Target
	  }

/**
 * Base executor: shared ownership and command validation for stores and transactions.
 *
 * Count and snapshot-returning runs over a writable target. Stores and scoped
 * transactions extend it; tables dispatch through the executor they are bound to.
 */
export abstract class AExecutor<Handle = unknown, Async extends boolean = true> {
	/** Shared by this executor and transactions bound to it. */
	abstract readonly owner: AExecutor<Handle, Async>
	/** Capability probe: whether this executor can serve `rows` mode (full affected snapshots). Defaults to `true`. */
	supportsWriteReturning(): boolean {
		return true
	}
	/**
	 * Run a write command, returning the affected count.
	 *
	 * @param target - writable root (must share this executor's `owner`)
	 * @param command - one of `insert`/`update`/`delete`/`upsert`/`mergeFrom`
	 */
	execute<Target extends object, Source = any>(
		target: WriteTarget<Target, Handle, Async>,
		command: WriteCommand<NoInfer<Target>, Source>
	): Await<Async, number> {
		this.check(target, command)
		return this.doExecute(target, command, 'count')
	}
	/**
	 * Run a write command, returning affected snapshots (clones, in source order for merges).
	 */
	executeReturning<Target extends object, Source = any>(
		target: WriteTarget<Target, Handle, Async>,
		command: WriteCommand<NoInfer<Target>, Source>
	): Await<Async, readonly Target[]> {
		this.check(target, command)
		return this.doExecute(target, command, 'rows')
	}
	private check<Target extends object, Source>(
		target: WriteTarget<Target, Handle, Async>,
		command: WriteCommand<Target, Source>
	): void {
		if (target.owner !== this.owner)
			throw new Error('Write target belongs to another CUD executor.')
		assertWriteAllowed(command)
	}
	protected abstract doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, Handle, Async>,
		command: WriteCommand<Target, Source>,
		result: 'count'
	): Await<Async, number>
	protected abstract doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, Handle, Async>,
		command: WriteCommand<Target, Source>,
		result: 'rows'
	): Await<Async, readonly Target[]>
	protected abstract doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, Handle, Async>,
		command: WriteCommand<Target, Source>,
		result: 'count' | 'rows'
	): Await<Async, number | readonly Target[]>
}

/**
 * Deprecated alias of {@link AExecutor}: kept importable so existing `CUD` references keep compiling.
 *
 * @deprecated Use {@link AExecutor}.
 */
export type CUD<Handle = unknown> = AExecutor<Handle>

export interface Transaction<Handle = unknown> extends AExecutor<Handle> {
	/**
	 * Commit staged writes. Swaps staged copies into the live collection (memory)
	 * or commits the DB transaction.
	 *
	 * @throws when already committed or rolled back
	 */
	commit(): Promise<void>
	/**
	 * Discard staged writes without touching the live collection.
	 *
	 * @throws when already committed or rolled back
	 */
	rollback(): Promise<void>
	/**
	 * Query the transaction's staged view of a writable root.
	 *
	 * Reads the staged view (memory) or the transaction connection (SQL).
	 * Observes the transaction's own writes, shares staged state across
	 * aliases of the same handle, and rejects execution after settlement —
	 * including queries derived before settlement and iterators already in
	 * progress.
	 *
	 * @param target - writable root declared for this transaction (must share this executor's `owner`)
	 * @returns `QuerySource` over the staged view (guarded: rejects after settlement)
	 * @throws when the transaction is settled, or the target belongs to another executor
	 */
	query<Entry extends object>(target: WriteTarget<Entry, Handle>): QuerySource<Entry>
}

/**
 * Combinator method names on `QuerySource` that return another query
 * (deferred). Everything else function-valued is treated as a terminal or
 * inspection and is settlement-guarded.
 */
const SCOPED_COMBINATORS: ReadonlySet<string> = new Set([
	'where',
	'whereIndexed',
	'select',
	'selectIndexed',
	'concat',
	'union',
	'unionBy',
	'intersect',
	'intersectBy',
	'except',
	'exceptBy',
	'distinctBy',
	'reverse',
	'append',
	'prepend',
	'skipWhile',
	'takeWhile',
	'skipLast',
	'takeLast',
	'chunk',
	'zip',
	'selectMany',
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
	'order',
	'orderDescending',
	'countBy',
	'defaultIfEmpty',
	'cast',
	'ofType',
])

/** Inspection helpers that compile without executing — allowed after settlement. */
const SCOPED_INSPECTION: ReadonlySet<string> = new Set(['toSQL', 'toQueryPlan'])

function scopedSettledError(): Error {
	return new Error('Transaction query has settled; scoped reads are no longer available.')
}

function isScopedQueryLike(value: unknown): value is QuerySource<never> {
	return (
		value != null &&
		typeof (value as { toArray?: unknown }).toArray === 'function' &&
		typeof (value as { where?: unknown }).where === 'function'
	)
}

/**
 * Guard a scoped transaction query so every terminal/iterator execution
 * rejects after settlement, while derived queries created before settlement
 * stay guarded through cloning.
 *
 * Combinators return recursively guarded queries; terminals throw (sync) or
 * reject (async callers `await` the throw) once `isSettled()` is true.
 * Async/sync iterators check settlement on every `next()`, so iteration
 * already in progress also rejects after commit/rollback. `toSQL()` /
 * `toQueryPlan()` remain available for inspection.
 *
 * @param source - scoped query to guard (memory staged view or transaction-connection query)
 * @param isSettled - reads the owning transaction's settlement flag
 * @returns guarded query sharing the same owner and settlement lifecycle
 */
export function guardScopedQuery<Entry>(
	source: QuerySource<Entry>,
	isSettled: () => boolean
): QuerySource<Entry> {
	const wrap = <T>(inner: T): T => {
		if (!isScopedQueryLike(inner)) return inner
		return new Proxy(inner as object, handler) as unknown as T
	}
	const handler: ProxyHandler<object> = {
		get(target, prop, _receiver) {
			if (prop === Symbol.asyncIterator) {
				return () => {
					const inner = (target as QuerySource<Entry>)[Symbol.asyncIterator]()
					const it = inner as AsyncIterator<Entry>
					return {
						next: (...args: unknown[]) => {
							if (isSettled()) return Promise.reject(scopedSettledError())
							return Promise.resolve(it.next(...(args as [])))
						},
						return: it.return?.bind(it),
						throw: it.throw?.bind(it),
						[Symbol.asyncIterator]() {
							return this
						},
					}
				}
			}
			if (prop === Symbol.iterator) {
				return () => {
					const sync = (target as unknown as Iterable<Entry>)[Symbol.iterator]()
					const it = sync as Iterator<Entry>
					return {
						next: (...args: unknown[]) => {
							if (isSettled()) throw scopedSettledError()
							return it.next(...(args as []))
						},
						return: it.return?.bind(it),
						throw: it.throw?.bind(it),
						[Symbol.iterator]() {
							return this
						},
					}
				}
			}
			if (prop === 'syncSource') {
				return wrap(Reflect.get(target, prop, target))
			}
			const value = Reflect.get(target, prop, target)
			if (typeof value !== 'function') return value
			const name = prop as string
			if (SCOPED_COMBINATORS.has(name)) {
				return (...args: unknown[]) =>
					wrap((value as (...a: unknown[]) => unknown).apply(target, args))
			}
			if (SCOPED_INSPECTION.has(name)) {
				return (...args: unknown[]) => (value as (...a: unknown[]) => unknown).apply(target, args)
			}
			return (...args: unknown[]) => {
				if (isSettled()) throw scopedSettledError()
				return wrap((value as (...a: unknown[]) => unknown).apply(target, args))
			}
		},
		has(target, prop) {
			return Reflect.has(target, prop)
		},
	}
	return wrap(source)
}

/**
 * Shared validation for engines and providers before a write is performed.
 * Rejects whole-table `update`/`delete` (empty object match) without explicit opt-in.
 *
 * @param command - write command to validate (only `update`/`delete` checked; `deleteFrom` carries a function match)
 * @throws when an object match supplies no defined field and `allowFullTable` is not set
 * @example
 * ```ts
 * assertWriteAllowed({ kind: 'delete', match: {} }) // throws
 * ```
 */
export function assertWriteAllowed<Target extends object, Source>(
	command: WriteCommand<Target, Source>
): void {
	if (command.kind !== 'update' && command.kind !== 'delete') return
	if (typeof command.match === 'function') return
	const supplied = Object.values(command.match).some((value) => value !== undefined)
	if (!supplied && !command.allowFullTable) {
		throw new Error(
			'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
		)
	}
}
