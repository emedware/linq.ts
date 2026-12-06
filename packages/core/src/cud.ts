import type { QuerySource } from './query'

/**
 * A root the provider can write to. Derived queries remain read-only — only the
 * mutable root returned by a provider's `from()` carries the `handle`.
 */
export interface WriteTarget<Entry extends object, Handle = unknown> extends QuerySource<Entry> {
	readonly handle: Handle
}

/** Alias of {@link WriteTarget}: a writable root for `CUD.execute`. */
export type CudSource<Entry extends object, Handle = unknown> = WriteTarget<Entry, Handle>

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
			readonly source: QuerySource<Source>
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
			readonly source: QuerySource<Source>
			readonly match: (target: Target, source: Source) => boolean
			readonly whenMatched: (target: Target, source: Source) => Partial<Target>
			readonly whenNotMatched?: (source: Source) => Target
	  }
	| {
			readonly kind: 'mergeFrom'
			readonly source: QuerySource<Source>
			readonly match: (target: Target, source: Source) => boolean
			readonly whenMatched?: (target: Target, source: Source) => Partial<Target>
			readonly whenNotMatched: (source: Source) => Target
	  }

/**
 * Provider write executor. Engines build commands and expose their own public API;
 * this is the shared `execute` / `executeReturning` contract.
 */
export interface CUD<Handle = unknown> {
	/** Shared by this executor and transactions bound to it. */
	readonly owner: CUD<Handle>
	/**
	 * Run a write command, returning the affected count.
	 *
	 * @param target - writable root (must share this executor's `owner`)
	 * @param command - one of `insert`/`update`/`delete`/`upsert`/`mergeFrom`
	 * @returns number of affected rows
	 * @throws when the target belongs to another executor, or on empty-match whole-table writes without `allowFullTable`
	 * @example
	 * ```ts
	 * await provider.execute(target, { kind: 'delete', match: { id: 1 } })
	 * ```
	 */
	execute<Target extends object, Source = any>(
		target: WriteTarget<Target, Handle>,
		command: WriteCommand<NoInfer<Target>, Source>
	): Promise<number>
	/**
	 * Run a write command, returning affected snapshots (clones, in source order for merges).
	 *
	 * @param target - writable root (must share this executor's `owner`)
	 * @param command - one of `insert`/`update`/`delete`/`upsert`/`mergeFrom`
	 * @returns readonly affected-row snapshots
	 * @throws when the target belongs to another executor, or on empty-match whole-table writes without `allowFullTable`
	 */
	executeReturning<Target extends object, Source = any>(
		target: WriteTarget<Target, Handle>,
		command: WriteCommand<NoInfer<Target>, Source>
	): Promise<readonly Target[]>
	/**
	 * Optional capability probe: whether this executor can serve `rows` mode
	 * (full affected snapshots) for write commands. The shared write-target
	 * binding and `WriteOnlyQuerySource` preflight this before evaluating
	 * sources or mutating, so unsupported returning modes reject early.
	 * Defaults to `true` (memory, IndexedDB); SQL providers override by dialect.
	 */
	supportsWriteReturning?(): boolean
}

export interface Transaction<Handle = unknown> extends CUD<Handle> {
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
}

export interface TransactionalCUD<Handle = unknown> extends CUD<Handle> {
	/**
	 * Start a staged transaction: `query()` reads the staged view, `execute()`
	 * stages writes, `commit()` applies them, `rollback()` discards them.
	 *
	 * @returns a new transaction bound to this executor's owner
	 */
	beginTransaction(): Promise<Transaction<Handle>>
}

/**
 * Transaction with scoped reads over declared writable targets.
 *
 * `query(target)` reads the transaction's staged view (memory) or its
 * connection (SQL) for a target declared at creation. Scoped queries observe
 * the transaction's own writes, share staged state across aliases of the same
 * handle, and reject execution after settlement — including queries derived
 * before settlement and iterators already in progress.
 *
 * Additive: existing `Transaction` implementations keep working; providers
 * opt in by also implementing {@link ScopedTransactionalCUD}.
 */
export interface ScopedTransaction<Handle = unknown> extends Transaction<Handle> {
	/**
	 * Query the transaction's scoped view of a writable root.
	 *
	 * @param target - writable root declared for this transaction (must share this executor's `owner`)
	 * @returns `QuerySource` over the scoped view (guarded: rejects after settlement)
	 * @throws when the transaction is settled, or the target belongs to another executor
	 */
	query<Entry extends object>(target: WriteTarget<Entry, Handle>): QuerySource<Entry>
}

/**
 * Executor capable of declared-target scoped transactions for direct roots.
 *
 * `beginScopedTransaction(targets)` opens a transaction scoped to exactly the
 * given writable roots. All targets must be writable and share this
 * executor's `owner`; invalid targets reject before any mutation. The
 * returned {@link ScopedTransaction} exposes `query(target)` over the scoped
 * view. Existing `beginTransaction()` callers remain supported.
 *
 * Additive: providers implement this alongside `TransactionalCUD`; engines
 * probe for it to conditionally expose `transaction()`.
 */
export interface ScopedTransactionalCUD<Handle = unknown> extends TransactionalCUD<Handle> {
	/**
	 * Start a transaction scoped to the declared writable targets.
	 *
	 * @param targets - writable roots this transaction may read/write (ownership validated)
	 * @returns a new scoped transaction bound to this executor's owner
	 * @throws when any target belongs to another executor
	 */
	beginScopedTransaction(
		targets: readonly WriteTarget<object, Handle>[]
	): Promise<ScopedTransaction<Handle>>
}

/** Probe for the additive scoped-transaction capability (engines use this, never `instanceof`). */
export function hasScopedTransactions<Handle>(
	executor: CUD<Handle>
): executor is CUD<Handle> & ScopedTransactionalCUD<Handle> {
	return (
		executor != null &&
		typeof (executor as Partial<ScopedTransactionalCUD<Handle>>).beginScopedTransaction ===
			'function'
	)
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
 * Shared target-bound CUD dispatch capability (task 3.1).
 *
 * The direct engine publishes this on every writable root it creates,
 * including transaction-scoped bound roots. LQ lowering calls the binding
 * instead of reconstructing an executor from `owner`, so scoped transactions
 * keep their actual executor (transaction, not parent provider).
 *
 * Raw read roots and arrays carry no binding and are invalid write targets.
 * Future engines (EFL — see `add-efl-engine`, not yet implemented) may publish
 * a compatible binding only when they define the corresponding command/result
 * lifecycle; until then their sets reject unsupported direct CUD syntax without
 * bypassing tracking or `saveChanges`. Third-party/foreign targets fail
 * explicitly via `getWriteBinding`.
 */
export const WRITE_TARGET_BINDING = Symbol.for('linq.ts/write-target-binding')

/**
 * Dispatch functions captured with the real executor and original target.
 * `options` are the pending `writeOptions` (see `write-only.ts`) merged into
 * the command the LQ layer builds.
 */
export interface WriteTargetBinding<Entry extends object = object, Handle = unknown> {
	/** Original writable root handle (table name, store name, live collection). */
	readonly handle: Handle
	/** Opaque provider provenance shared with the owning executor. */
	readonly owner: object
	/** Run the command, returning the affected count. */
	execute<Source = unknown>(command: WriteCommand<NoInfer<Entry>, Source>): Promise<number>
	/**
	 * Run the command, returning affected snapshots. May reject synchronously
	 * when the target/dialect cannot produce returning rows — LQ preflights
	 * this before evaluating sources so unsupported modes fail without mutation.
	 */
	executeReturning<Source = unknown>(
		command: WriteCommand<NoInfer<Entry>, Source>
	): Promise<readonly Entry[]>
	/** Preflight: whether this target can serve `rows` mode (returning). */
	supportsReturning(): boolean
}

/**
 * Read the shared dispatch binding from a candidate write target.
 *
 * Probes `value[WRITE_TARGET_BINDING]` through the prototype chain (so the
 * direct engine's proxy views cooperate) and accepts provider wrappers that
 * forward it as an own/inherited property. Anything else — raw roots, arrays,
 * derived queries, read-only sources — yields `undefined` and the caller
 * rejects with a target error.
 */
export function getWriteBinding<Entry extends object = object, Handle = unknown>(
	value: unknown
): WriteTargetBinding<Entry, Handle> | undefined {
	if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return undefined
	const binding = (value as Record<PropertyKey, unknown>)[WRITE_TARGET_BINDING]
	if (binding != null && typeof binding === 'object') {
		const b = binding as Partial<WriteTargetBinding<Entry, Handle>>
		if (
			typeof b.execute === 'function' &&
			typeof b.executeReturning === 'function' &&
			typeof b.supportsReturning === 'function' &&
			'handle' in (b as object)
		) {
			return b as WriteTargetBinding<Entry, Handle>
		}
	}
	return undefined
}

/**
 * Require a dispatch binding on `target`, validating executor ownership.
 *
 * @param expectedOwner - owning executor the binding must share (rejects foreign targets)
 */
export function requireWriteBinding<Entry extends object = object, Handle = unknown>(
	target: unknown,
	expectedOwner: object,
	op = 'write'
): WriteTargetBinding<Entry, Handle> {
	const binding = getWriteBinding<Entry, Handle>(target)
	if (!binding) {
		throw new Error(
			`${op} target must be a writable engine root with a write-target binding ` +
				`(compose it via directCrud(provider).from(...)/table(...)/store(...)); ` +
				`raw read roots and arrays are not valid write targets.`
		)
	}
	if (binding.owner !== expectedOwner) {
		throw new Error(`${op} target belongs to another CUD executor.`)
	}
	return binding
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

/** Optional provider base for ownership and command validation. */
export abstract class ACud<Handle = unknown> implements CUD<Handle> {
	/**
	 * Owner token shared by this executor, its roots, and its transactions.
	 * Databases return `this`; transactions capture the parent's owner.
	 */
	abstract readonly owner: CUD<Handle>

	async execute<Target extends object, Source = any>(
		target: WriteTarget<Target, Handle>,
		command: WriteCommand<NoInfer<Target>, Source>
	): Promise<number> {
		this.check(target, command)
		return this.doExecute(target, command, 'count')
	}

	async executeReturning<Target extends object, Source = any>(
		target: WriteTarget<Target, Handle>,
		command: WriteCommand<NoInfer<Target>, Source>
	): Promise<readonly Target[]> {
		this.check(target, command)
		return this.doExecute(target, command, 'rows')
	}

	private check<Target extends object, Source>(
		target: WriteTarget<Target, Handle>,
		command: WriteCommand<Target, Source>
	): void {
		if (target.owner !== this.owner)
			throw new Error('Write target belongs to another CUD executor.')
		assertWriteAllowed(command)
	}

	protected abstract doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, Handle>,
		command: WriteCommand<Target, Source>,
		result: 'count'
	): Promise<number>
	protected abstract doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, Handle>,
		command: WriteCommand<Target, Source>,
		result: 'rows'
	): Promise<readonly Target[]>
	protected abstract doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, Handle>,
		command: WriteCommand<Target, Source>,
		result: 'count' | 'rows'
	): Promise<number | readonly Target[]>
}
