import type {
	CUD,
	Match,
	Patch,
	ScopedTransactionalCUD,
	WriteCommand,
	WriteTarget,
	WriteTargetBinding,
} from './cud'
import { guardScopedQuery, hasScopedTransactions, WRITE_TARGET_BINDING } from './cud'
import type { QuerySource } from './query'
import { cached1, overProto } from './utils'

type UpdateOptions = Pick<
	Extract<WriteCommand<object>, { kind: 'update' }>,
	'expected' | 'allowFullTable'
>
type DeleteOptions = Pick<
	Extract<WriteCommand<object>, { kind: 'delete' }>,
	'expected' | 'allowFullTable'
>
type MergeActions<Entry extends object, Source> =
	| {
			whenMatched: (target: Entry, source: Source) => Partial<Entry>
			whenNotMatched?: (source: Source) => Entry
	  }
	| {
			whenMatched?: (target: Entry, source: Source) => Partial<Entry>
			whenNotMatched: (source: Source) => Entry
	  }

/** Count and row-getting (`*Get`) variants of each write command, bound to a writable root. */
export interface DirectWrites<Entry extends object> {
	insert(rows: readonly Entry[]): Promise<number>
	insertGet(rows: readonly Entry[]): Promise<readonly Entry[]>
	update(match: Match<Entry>, patch: Patch<Entry>, options?: UpdateOptions): Promise<number>
	updateGet(
		match: Match<Entry>,
		patch: Patch<Entry>,
		options?: UpdateOptions
	): Promise<readonly Entry[]>
	delete(match: Match<Entry>, options?: DeleteOptions): Promise<number>
	deleteGet(match: Match<Entry>, options?: DeleteOptions): Promise<readonly Entry[]>
	deleteFrom<Source>(
		source: QuerySource<Source>,
		match: (target: Entry, source: Source) => boolean,
		options?: DeleteOptions
	): Promise<number>
	deleteFromGet<Source>(
		source: QuerySource<Source>,
		match: (target: Entry, source: Source) => boolean,
		options?: DeleteOptions
	): Promise<readonly Entry[]>
	upsert(match: Match<Entry>, insert: Entry, patch: Patch<Entry>): Promise<number>
	upsertGet(match: Match<Entry>, insert: Entry, patch: Patch<Entry>): Promise<readonly Entry[]>
	mergeFrom<Source>(
		source: QuerySource<Source>,
		match: (target: Entry, source: Source) => boolean,
		actions: MergeActions<Entry, Source>
	): Promise<number>
	mergeFromGet<Source>(
		source: QuerySource<Source>,
		match: (target: Entry, source: Source) => boolean,
		actions: MergeActions<Entry, Source>
	): Promise<readonly Entry[]>
}

const directPrototype = cached1(
	<Handle>(executor: CUD<Handle>): DirectWrites<object> => ({
		insert(this: WriteTarget<object, Handle>, rows) {
			return executor.execute(this, { kind: 'insert', rows })
		},
		insertGet(this: WriteTarget<object, Handle>, rows) {
			return executor.executeReturning(this, { kind: 'insert', rows })
		},
		update(this: WriteTarget<object, Handle>, match, patch, options) {
			return executor.execute(this, { ...options, kind: 'update', match, patch })
		},
		updateGet(this: WriteTarget<object, Handle>, match, patch, options) {
			return executor.executeReturning(this, { ...options, kind: 'update', match, patch })
		},
		delete(this: WriteTarget<object, Handle>, match, options) {
			return executor.execute(this, { ...options, kind: 'delete', match })
		},
		deleteGet(this: WriteTarget<object, Handle>, match, options) {
			return executor.executeReturning(this, { ...options, kind: 'delete', match })
		},
		deleteFrom<Source>(
			this: WriteTarget<object, Handle>,
			source: QuerySource<Source>,
			match: (target: object, source: Source) => boolean,
			options?: DeleteOptions
		) {
			return executor.execute(this, { ...options, kind: 'deleteFrom', source, match })
		},
		deleteFromGet<Source>(
			this: WriteTarget<object, Handle>,
			source: QuerySource<Source>,
			match: (target: object, source: Source) => boolean,
			options?: DeleteOptions
		) {
			return executor.executeReturning(this, { ...options, kind: 'deleteFrom', source, match })
		},
		upsert(this: WriteTarget<object, Handle>, match, insert, patch) {
			return executor.execute(this, { kind: 'upsert', match, insert, patch })
		},
		upsertGet(this: WriteTarget<object, Handle>, match, insert, patch) {
			return executor.executeReturning(this, { kind: 'upsert', match, insert, patch })
		},
		mergeFrom<Source>(
			this: WriteTarget<object, Handle>,
			source: QuerySource<Source>,
			match: (target: object, source: Source) => boolean,
			actions: MergeActions<object, Source>
		) {
			return executor.execute(this, { kind: 'mergeFrom', source, match, ...actions })
		},
		mergeFromGet<Source>(
			this: WriteTarget<object, Handle>,
			source: QuerySource<Source>,
			match: (target: object, source: Source) => boolean,
			actions: MergeActions<object, Source>
		) {
			return executor.executeReturning(this, { kind: 'mergeFrom', source, match, ...actions })
		},
	})
)

type DirectFrom<Source> =
	Source extends WriteTarget<infer Entry, any> ? Source & DirectWrites<Entry> : Source

/**
 * Transaction-bound view of one writable root: ordinary queries over the
 * scoped view plus {@link DirectWrites} staged through the transaction.
 *
 * Derived views stay read-only — only the exact bound root carries writes.
 */
export type DirectTransactionRoot<Source> =
	Source extends WriteTarget<infer Entry, any> ? Source & DirectWrites<Entry> : never

/** Entry inferred from a declared named target (rejects read-only roots to `never`). */
export type EntryOfTarget<Source> = Source extends WriteTarget<infer Entry, any> ? Entry : never

/** Named targets mapped to transaction-bound roots, preserving keys and entry types. */
export type DirectTransactionTargets<Targets extends Record<string, unknown>> = {
	[K in keyof Targets]: Targets[K] extends WriteTarget<infer Entry, any>
		? Targets[K] & DirectWrites<Entry>
		: never
}

/**
 * Conditional transaction exposure: only providers whose executor supports
 * declared-target scoped transactions expose `transaction()` in the type and
 * at runtime. Others omit it entirely.
 */
export type WithDirectTransaction<Provider> =
	Provider extends ScopedTransactionalCUD<any>
		? {
				/**
				 * Run one atomic callback over named writable roots.
				 *
				 * Each declared target is validated (writable, owned by this view)
				 * before the callback runs; bound roots share one transaction with
				 * read-own-write queries. Commits on success and resolves the
				 * callback result after commit; rolls back and rethrows on failure.
				 * Escaped roots reject after settlement. Read-only roots are
				 * rejected at runtime (own `'handle'` check); entry types flow
				 * from the declared writable targets.
				 *
				 * @param targets - record of writable roots, e.g. `{ users, audit }`
				 * @param callback - receives the bound roots; its awaited result resolves after commit
				 */
				transaction<
					Targets extends Record<string, WriteTarget<object, any> | QuerySource<unknown>>,
					Result,
				>(
					targets: Targets & { [K in keyof Targets]: WriteTarget<EntryOfTarget<Targets[K]>, any> },
					callback: (bound: DirectTransactionTargets<Targets>) => Result | Promise<Result>
				): Promise<Awaited<Result>>
			}
		: unknown
/**
 * Provider view whose writable `from()` roots also expose {@link DirectWrites}.
 *
 * NOTE: `Omit` copies only the public surface — protected members (e.g.
 * `ACud.doExecute`) are dropped. Userland composition that must stay
 * assignable to a concrete provider class MUST declare an explicit
 * `interface DirectX extends X { from(...) }` at the composition site —
 * neither the provider nor the engine ships such a coupling.
 */
export type DirectProvider<Provider extends { from: (...args: any[]) => QuerySource<any> }> = Omit<
	Provider,
	'from'
> &
	WithDirectTransaction<Provider> &
	DirectTable<Provider> &
	DirectStore<Provider> & {
		/**
		 * Object collections: the engine wraps writable roots, so direct
		 * methods are statically available. (`Entry[] | Set<Entry>` is the
		 * documented object-collection convention — not a provider import.)
		 */
		from<Entry extends object>(
			source: Entry[] | Set<Entry>
		): WriteTarget<Entry, any> & DirectWrites<Entry>
		/** Everything else: the provider's own root type (read-only, unwrapped). */
		from(...args: Parameters<Provider['from']>): DirectFrom<ReturnType<Provider['from']>>
	}

/**
 * Conditional `table()` override: when the provider declares a writable
 * `table(name)` root (Knex), the composed view returns it with
 * {@link DirectWrites} so it can also serve as a named transaction target.
 * Providers without `table()` get no extra member.
 */
export type DirectTable<Provider> = Provider extends {
	table: (name: string) => infer Root
}
	? {
			table<Entry extends object>(
				name: string
			): Root extends WriteTarget<Entry, infer _H> ? Root & DirectWrites<Entry> : Root
		}
	: unknown

/**
 * Conditional `store()` override: when the provider declares a writable
 * `store(name)` root (IndexedDB), the composed view returns it with
 * {@link DirectWrites} so it can also serve as a named transaction target.
 * Providers without `store()` get no extra member.
 */
export type DirectStore<Provider> = Provider extends {
	store: (name: string) => infer Root
}
	? {
			store<Entry extends object>(
				name: string
			): Root extends WriteTarget<Entry, infer _H> ? Root & DirectWrites<Entry> : Root
		}
	: unknown

/**
 * Compose engine + provider in userland: wrap any provider's writable `from()`
 * roots with {@link DirectWrites}. When the provider supports declared-target
 * scoped transactions, the composed view also exposes `transaction()`.
 * Neither side imports the other — both only share the `cud.ts`/`query` contracts.
 */
/**
 * Publish the shared target-bound dispatch binding on one writable root.
 *
 * Wraps `source` so the binding is visible through the proxy (`get`,
 * `has`, `getOwnPropertyDescriptor`) while reads delegate to the underlying
 * root and writes run through the direct mixin. The binding captures the
 * real dispatch executor (`dispatchExecutor`: raw provider for plain roots,
 * live transaction for scoped roots) plus the original handle, and its
 * `owner` matches the bound root's `owner` so `requireWriteBinding` accepts
 * roots from this view and rejects foreign ones.
 */
function withWriteBinding<Entry extends object, Handle>(
	source: WriteTarget<Entry, Handle>,
	writes: DirectWrites<Entry>,
	dispatchExecutor: CUD<Handle>,
	boundOwner: object
): WriteTarget<Entry, Handle> & DirectWrites<Entry> {
	const binding: WriteTargetBinding<Entry, Handle> = {
		handle: source.handle,
		owner: boundOwner,
		execute: <Source>(command: WriteCommand<NoInfer<Entry>, Source>) =>
			dispatchExecutor.execute(
				{
					handle: source.handle,
					owner: (dispatchExecutor as { owner: unknown }).owner,
				} as WriteTarget<Entry, Handle>,
				command
			),
		executeReturning: <Source>(command: WriteCommand<NoInfer<Entry>, Source>) =>
			dispatchExecutor.executeReturning(
				{
					handle: source.handle,
					owner: (dispatchExecutor as { owner: unknown }).owner,
				} as WriteTarget<Entry, Handle>,
				command
			),
		supportsReturning: () =>
			typeof (dispatchExecutor as Partial<CUD<Handle>>).supportsWriteReturning === 'function'
				? (dispatchExecutor as CUD<Handle>).supportsWriteReturning!()
				: true,
	}
	const view = overProto(source, writes)
	return new Proxy(view as object, {
		get(t, p, r) {
			if (p === WRITE_TARGET_BINDING) return binding
			return Reflect.get(t, p, r)
		},
		has(t, p) {
			if (p === WRITE_TARGET_BINDING) return true
			return Reflect.has(t, p)
		},
		getOwnPropertyDescriptor(t, p) {
			if (p === WRITE_TARGET_BINDING)
				return { value: binding, writable: false, enumerable: false, configurable: true }
			return Reflect.getOwnPropertyDescriptor(t, p)
		},
	}) as WriteTarget<Entry, Handle> & DirectWrites<Entry>
}

export const directCrud = cached1(
	<Provider extends CUD<any> & { from: (...args: any[]) => QuerySource<any> }>(
		executor: Provider
	): DirectProvider<Provider> => {
		let provider: DirectProvider<Provider>
		const proto: Record<string | symbol, unknown> = {
			from(...args: Parameters<Provider['from']>) {
				const source = executor.from.apply(provider, args)
				return 'handle' in source
					? withWriteBinding(
							source as WriteTarget<object>,
							directPrototype(provider),
							executor as unknown as CUD<unknown>,
							(provider as unknown as { owner?: unknown }).owner ?? provider
						)
					: source
			},
		}
		if ('table' in executor && typeof (executor as Record<string, unknown>).table === 'function') {
			const tableFn = (executor as unknown as { table: (...a: unknown[]) => unknown }).table
			proto.table = function table(...args: unknown[]) {
				// NB: `overProto` invokes this with the raw executor as `this`;
				// call through the closure `provider` so the raw provider binds
				// roots to the composed owner (transaction targets validate).
				const source = (tableFn as (...a: unknown[]) => object).apply(provider, args)
				return 'handle' in source
					? withWriteBinding(
							source as WriteTarget<object>,
							directPrototype(provider),
							executor as unknown as CUD<unknown>,
							(provider as unknown as { owner?: unknown }).owner ?? provider
						)
					: source
			}
		}
		if ('store' in executor && typeof (executor as Record<string, unknown>).store === 'function') {
			const storeFn = (executor as unknown as { store: (...a: unknown[]) => unknown }).store
			proto.store = function store(...args: unknown[]) {
				const source = (storeFn as (...a: unknown[]) => object).apply(provider, args)
				return 'handle' in source
					? withWriteBinding(
							source as WriteTarget<object>,
							directPrototype(provider),
							executor as unknown as CUD<unknown>,
							(provider as unknown as { owner?: unknown }).owner ?? provider
						)
					: source
			}
		}
		if (hasScopedTransactions(executor)) {
			const scoped = executor as Provider & ScopedTransactionalCUD<unknown>
			proto.transaction = function transaction(
				targets: Record<string, WriteTarget<object, unknown>>,
				callback: (bound: Record<string, unknown>) => unknown
			): Promise<unknown> {
				// NB: overProto invokes proto fns with the raw executor as
				// `this`; the composed view lives in the closure instead.
				// Invoke `beginScopedTransaction` as an own property of the
				// raw executor's proto chain? No — pass providerView so the
				// provider validates against the composed owner (see mem/knex
				// `beginScopedTransaction` receiver handling).
				return runDirectTransaction(
					provider,
					scoped,
					providerViewShim(provider, scoped),
					targets,
					callback
				)
			}
		}
		provider = overProto(executor, proto) as unknown as DirectProvider<Provider>
		return provider
	}
)

/** Shadow receiver carrying the composed-view owner for `beginScopedTransaction` validation. */
function providerViewShim(providerView: CUD<unknown>, scopedExecutor: CUD<unknown>): object {
	const shim: Record<string | symbol, unknown> = Object.create(
		Object.getPrototypeOf(scopedExecutor as object),
		{
			owner: { value: (providerView as { owner?: unknown }).owner, enumerable: true },
		}
	)
	// `knex` is protected on the raw provider — unreadable off the shadow.
	// Carry the raw connection explicitly (`__knexConn`) so the shadow
	// receiver can open the transaction (see Knex `beginScopedTransaction`).
	// Define non-enumerably: the forbidden-name check enumerates own keys.
	const conn =
		(scopedExecutor as unknown as { __knexConn?: unknown }).__knexConn ??
		(scopedExecutor as unknown as { knex?: unknown }).knex
	if (conn != null) Object.defineProperty(shim, '__knexConn', { value: conn, enumerable: false })
	return shim
}

/** Own enumerable string-keyed entries; rejects arrays, null, and prototype keys. */
function directTargetsEntries(
	targets: Record<string, WriteTarget<object, unknown>>
): [string, WriteTarget<object, unknown>][] {
	if (targets == null || typeof targets !== 'object' || Array.isArray(targets)) {
		throw new Error(
			'transaction() targets must be a record of writable roots, e.g. { users, audit }.'
		)
	}
	const entries: [string, WriteTarget<object, unknown>][] = []
	for (const key of Object.keys(targets)) {
		if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
			throw new Error(`transaction() target name '${key}' is reserved.`)
		}
		const target = (targets as Record<string, unknown>)[key] as WriteTarget<object, unknown>
		if (target == null || typeof target !== 'object' || !('handle' in target)) {
			throw new Error(
				`transaction() target '${key}' must be a writable root with a handle (got a read-only or invalid root).`
			)
		}
		entries.push([key, target])
	}
	return entries
}

/**
 * Validate declared targets, open one scoped transaction, bind each original
 * target handle to a transaction-bound root (writes route to the original
 * handle, reads use the guarded scoped query), invoke the callback once, and
 * settle: commit on success (resolving the callback result after commit),
 * rollback on failure (preserving callback-error identity, or an
 * AggregateError([callbackError, rollbackError]) when rollback fails).
 */
async function runDirectTransaction(
	providerView: CUD<unknown> & { from?: unknown },
	scopedExecutor: CUD<unknown> & ScopedTransactionalCUD<unknown>,
	beginReceiver: object,
	targets: Record<string, WriteTarget<object, unknown>>,
	callback: (bound: Record<string, unknown>) => unknown
): Promise<unknown> {
	if (typeof callback !== 'function') {
		throw new Error('transaction() requires a callback receiving the bound roots.')
	}
	const entries = directTargetsEntries(targets)
	for (const [key, target] of entries) {
		if ((target as { owner?: unknown }).owner !== (providerView as { owner?: unknown }).owner) {
			throw new Error(
				`transaction() target '${key}' belongs to another CUD executor; pass roots from this composed view.`
			)
		}
	}
	const rawTargets = entries.map(([, target]) => target as WriteTarget<object, unknown>)
	// Pass the composed-view owner through a shadow receiver: Mem/Knex
	// `beginScopedTransaction` reads the receiver's owner for validation while
	// private state (`stagingFor`, connection) lives on the raw executor.
	// Validation already ran above; no connection work precedes it.
	const beginScopedFn = (
		scopedExecutor as unknown as {
			beginScopedTransaction: (targets: readonly WriteTarget<object, unknown>[]) => Promise<unknown>
		}
	).beginScopedTransaction
	const trx = (await beginScopedFn.call(
		beginReceiver,
		rawTargets as unknown as WriteTarget<object, unknown>[]
	)) as unknown as {
		query: (t: unknown) => QuerySource<object>
		commit: () => Promise<void>
		rollback: () => Promise<void>
		owner?: unknown
		isSettled?: unknown
	}
	let settled = false
	const bound: Record<string, unknown> = {}
	const markSettled = (): boolean => settled || trxIsSettled(trx)
	try {
		for (let i = 0; i < entries.length; i++) {
			const [key] = entries[i]
			// `trx.query` validates the target owner against the transaction
			// owner; scoped queries carry the composed-view owner via the
			// receiver-override path in `MemTransaction.query`/`KnexTransaction.query`.
			const scopedQuery = guardScopedQuery(
				(trx as { query: (t: unknown) => QuerySource<object> }).query(rawTargets[i]),
				markSettled
			)
			// Writes run through `trx` against the raw-executor-owned target (which
			// `stagingFor`/connection routing keys off via `handle`). The bound
			// view keeps full query behavior by delegating reads to the guarded
			// scoped query: a Proxy whose `get` first consults the scoped query
			// (so methods stay bound to the real query object), falling back to
			// the write-target identity for `handle`/`owner`. Direct methods
			// ignore their receiver and close over the raw target; `owner` on
			// the outer view stays the composed view for callback ergonomics.
			const queryTarget = scopedQuery as unknown as Record<string | symbol, unknown>
			const baseTarget = rawTargets[i] as unknown as Record<string | symbol, unknown>
			const readThrough: ProxyHandler<Record<string | symbol, unknown>> = {
				get(_t, prop) {
					if (prop === 'handle') return (baseTarget as { handle: unknown }).handle
					if (prop === 'owner') return (providerView as { owner?: unknown }).owner
					const value = Reflect.get(queryTarget as object, prop, queryTarget)
					if (typeof value === 'function')
						return (...args: unknown[]) =>
							(value as (...a: unknown[]) => unknown).apply(queryTarget, args)
					return value
				},
				has(_t, prop) {
					if (prop === 'handle' || prop === 'owner') return true
					return Reflect.has(queryTarget as object, prop)
				},
			}
			const writeTarget: Record<string | symbol, unknown> = new Proxy(baseTarget, readThrough)
			// TRX-owned identity for `trx.execute(writeTarget, …)` validation.
			const trxOwned = Object.create(writeTarget as object, {
				owner: { value: (trx as { owner?: unknown }).owner, enumerable: true },
			})
			// Transaction-scoped dispatch binding: the actual executor is the
			// live transaction (not the parent provider), so LQ lowering
			// through the binding observes the transaction's staged view and
			// rolls back with it. `owner` matches the bound root's view owner.
			const trxExecutor = trx as unknown as CUD<unknown>
			const boundWrites = directPrototype({
				execute: (_t: unknown, c: unknown) =>
					(trx as unknown as CUD<unknown>).execute(trxOwned as never, c as never),
				executeReturning: (_t: unknown, c: unknown) =>
					(trx as unknown as CUD<unknown>).executeReturning(trxOwned as never, c as never),
			} as unknown as CUD<unknown>)
			const binding: WriteTargetBinding<object, unknown> = {
				handle: (baseTarget as { handle: unknown }).handle,
				owner: (providerView as { owner?: unknown }).owner as object,
				execute: (command) => trxExecutor.execute(trxOwned as never, command as never),
				executeReturning: (command) =>
					trxExecutor.executeReturning(trxOwned as never, command as never),
				supportsReturning: () =>
					typeof (trxExecutor as Partial<CUD<unknown>>).supportsWriteReturning === 'function'
						? trxExecutor.supportsWriteReturning!()
						: true,
			}
			const boundRoot = new Proxy(
				overProto(
					Object.create(writeTarget as object, {
						owner: { value: (providerView as { owner?: unknown }).owner, enumerable: true },
					}),
					boundWrites
				) as object,
				{
					get(t, p, r) {
						if (p === WRITE_TARGET_BINDING) return binding
						return Reflect.get(t, p, r)
					},
					has(t, p) {
						if (p === WRITE_TARGET_BINDING) return true
						return Reflect.has(t, p)
					},
					getOwnPropertyDescriptor(t, p) {
						if (p === WRITE_TARGET_BINDING)
							return { value: binding, writable: false, enumerable: false, configurable: true }
						return Reflect.getOwnPropertyDescriptor(t, p)
					},
				}
			)
			bound[key] = boundRoot
		}
		for (const key of Object.keys(bound)) {
			Object.defineProperty(bound, key, { value: bound[key], enumerable: true })
		}
	} catch (bindingError) {
		try {
			await trx.rollback()
		} catch {
			// Binding failed before the callback ran: surface the binding error.
		}
		settled = true
		throw bindingError
	}
	let result: unknown
	try {
		result = await callback(bound)
	} catch (callbackError) {
		try {
			await trx.rollback()
		} catch (rollbackError) {
			settled = true
			throw new AggregateError(
				[callbackError, rollbackError],
				'Transaction callback failed and rollback also failed.'
			)
		}
		settled = true
		throw callbackError
	}
	try {
		await trx.commit()
	} catch (commitError) {
		settled = true
		throw commitError
	}
	settled = true
	return result
}

function trxIsSettled(trx: object): boolean {
	const settled = (trx as { isSettled?: unknown }).isSettled
	return typeof settled === 'boolean' ? settled : false
}
