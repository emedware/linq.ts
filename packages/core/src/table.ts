import type { BindValue } from './bindings'
import type {
	AExecutor,
	BaseWriteTarget,
	Match,
	Patch,
	WriteCommand,
	WriteCommandSource,
	WriteTarget,
} from './cud'
import type { LxValue } from './lx-types'
import {
	aggregateTerminalMethods,
	countMethod,
	elementTerminalMethods,
	groupJoinMethod,
	joinPairMethods,
	orderPagingMethods,
	selectManyMethod,
	sequenceMethods,
	setOpsMethods,
	toArrayMethod,
	whereSelectMethods,
	writeTailMethods,
} from './method-names'
import type { Await, IterableRoot, Predicate, Queryable, SameFlavor, SyncQueryable } from './query'
import type { AStore, TableDeleteOptions, TableMergeActions, TableUpdateOptions } from './store'
import { TABLE_SOURCE } from './table-brand'
import { installForwardingStubs } from './utils'
import { opaqueViewDependency, VIEW_SOURCE, type ViewSourceMeta, viewSourceOf } from './view-source'

export { isTable, TABLE_SOURCE } from './table-brand'

/**
 * Generic table base parameterized by `Async extends boolean`, following the
 * `QueryableShape<Entry, Async, Self>` precedent. Holds the shared write surface —
 * brand, handle/owner/store wiring, `executeCommand` dispatch, and all 14
 * write verbs returning `Await<Async, …>` — so sync tables are a generic
 * instantiation, not a copied runner. Read delegation stays per flavor:
 * `ATable` (async `Queryable`) and sync tables (sync `SyncQueryable`)
 * each expose their flavor's read surface.
 */
export abstract class ATableBase<Entry, Handle, Async extends boolean = true>
	implements BaseWriteTarget<Handle, Async>
{
	/** Capability brand (see {@link TABLE_SOURCE}). */
	readonly [TABLE_SOURCE] = true as const
	readonly entry?: Entry
	abstract readonly handle: Handle
	/**
	 * Owning executor. Plain tables bind to their store; transaction-bound
	 * roots reuse the base table's owner and redirect execution instead.
	 */
	abstract readonly owner: AExecutor<Handle, Async>
	/**
	 * Owning store: identity provider for ownership checks, and the default
	 * dispatch executor (`get executor()` returns it). The base types it as
	 * the executor interface so sync stores — which have no transactions yet
	 * — still satisfy the base; `ATable` narrows it back to `AStore` for
	 * async tables.
	 */
	abstract readonly store: AExecutor<Handle, Async>
	readonly isTransactionBound: boolean = false
	get executor(): AExecutor<Handle, Async> {
		return this.store
	}
	supportsReturning(): boolean {
		return this.executor.supportsWriteReturning()
	}
	executeCommand<S>(command: WriteCommand<NoInfer<Entry>, S>): Await<Async, number> {
		return this.executor.execute(
			this as unknown as WriteTarget<Entry & object, Handle, Async>,
			command as unknown as WriteCommand<NoInfer<Entry & object>, S>
		) as Await<Async, number>
	}
	executeCommandReturning<S>(
		command: WriteCommand<NoInfer<Entry>, S>
	): Await<Async, readonly Entry[]> {
		return this.executor.executeReturning(
			this as unknown as WriteTarget<Entry & object, Handle, Async>,
			command as unknown as WriteCommand<NoInfer<Entry & object>, S>
		) as unknown as Await<Async, readonly Entry[]>
	}
	insert(rows: readonly Entry[]): Await<Async, number> {
		return this.executeCommand({ kind: 'insert', rows })
	}
	insertGet(rows: readonly Entry[]): Await<Async, readonly Entry[]> {
		return this.executeCommandReturning({ kind: 'insert', rows })
	}
	update(m: Match<Entry>, p: Patch<Entry>, o?: TableUpdateOptions): Await<Async, number> {
		return this.executeCommand({ ...o, kind: 'update', match: m, patch: p })
	}
	updateGet(
		m: Match<Entry>,
		p: Patch<Entry>,
		o?: TableUpdateOptions
	): Await<Async, readonly Entry[]> {
		return this.executeCommandReturning({ ...o, kind: 'update', match: m, patch: p })
	}
	delete(m: Match<Entry>, o?: TableDeleteOptions): Await<Async, number> {
		return this.executeCommand({ ...o, kind: 'delete', match: m })
	}
	deleteGet(m: Match<Entry>, o?: TableDeleteOptions): Await<Async, readonly Entry[]> {
		return this.executeCommandReturning({ ...o, kind: 'delete', match: m })
	}
	deleteFrom<S>(
		s: WriteCommandSource<S>,
		m: (t: Entry, x: S) => boolean,
		o?: TableDeleteOptions
	): Await<Async, number> {
		return this.executeCommand({ ...o, kind: 'deleteFrom', source: s, match: m })
	}
	deleteFromGet<S>(
		s: WriteCommandSource<S>,
		m: (t: Entry, x: S) => boolean,
		o?: TableDeleteOptions
	): Await<Async, readonly Entry[]> {
		return this.executeCommandReturning({ ...o, kind: 'deleteFrom', source: s, match: m })
	}
	upsert(m: Match<Entry>, i: Entry, p: Patch<Entry>): Await<Async, number> {
		return this.executeCommand({ kind: 'upsert', match: m, insert: i, patch: p })
	}
	upsertGet(m: Match<Entry>, i: Entry, p: Patch<Entry>): Await<Async, readonly Entry[]> {
		return this.executeCommandReturning({ kind: 'upsert', match: m, insert: i, patch: p })
	}
	mergeFrom<S>(
		s: WriteCommandSource<S>,
		m: (t: Entry, x: S) => boolean,
		a: TableMergeActions<Entry, S>
	): Await<Async, number> {
		return this.executeCommand({ kind: 'mergeFrom', source: s, match: m, ...a })
	}
	mergeFromGet<S>(
		s: WriteCommandSource<S>,
		m: (t: Entry, x: S) => boolean,
		a: TableMergeActions<Entry, S>
	): Await<Async, readonly Entry[]> {
		return this.executeCommandReturning({ kind: 'mergeFrom', source: s, match: m, ...a })
	}
}

/**
 * Generic read-delegation base parameterized by `Async extends boolean`.
 *
 * Sits between `ATableBase` (writes) and the flavor leaves. Declares the
 * full shared `QueryableShape` surface with flavor-precise signatures —
 * `Await<Async, …>` terminals, `SameFlavor<Async, …>` combinators — and
 * implements each by delegating to a single flavor-erased `source()` view
 * (one localized `as` per body; `noExplicitAny` is off). Leaves only
 * flavor-specific members to subclasses: `ATable` keeps `queryable()`,
 * `toQueryable()` and the async iterator; `SyncMemTable` keeps
 * `syncQueryable()` and the sync iterator.
 */
export abstract class AQueryTable<Entry, Handle, Async extends boolean = true> extends ATableBase<
	Entry,
	Handle,
	Async
> {
	private static forwardingInstalled = false

	constructor() {
		super()
		// Install only when a table is constructed: a top-level mutation keeps
		// the entire table hierarchy alive in otherwise read-only bundles.
		if (!AQueryTable.forwardingInstalled) {
			installForwardingStubs(
				AQueryTable.prototype,
				aQueryTableReadMethods,
				(self: AQueryTable<object, unknown, boolean>) =>
					self.source() as unknown as Record<string, (...args: never[]) => unknown>
			)
			AQueryTable.forwardingInstalled = true
		}
	}

	/** Flavor pipeline both leaves provide (`queryable()` async, `syncQueryable()` sync). */
	protected abstract queryable(): Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	/**
	 * Flavor-erased delegation view: one intersection covering both surfaces.
	 * Public (not protected) so the forwarding installer can
	 * reach it — same reason `SyncMemTable`/`MemTable` expose `delegate`.
	 */
	source(): Queryable<Entry> & SyncQueryable<Entry> {
		return this.queryable() as Queryable<Entry> & SyncQueryable<Entry>
	}
	get [VIEW_SOURCE](): ViewSourceMeta {
		return (
			viewSourceOf(this.source()) ?? {
				dependencies: [opaqueViewDependency(this, 'table without source metadata')],
			}
		)
	}
	/**
	 * Bind closure values for remotely compiled lambdas.
	 *
	 * Bind FIRST — before the first operator that mentions the names. Values
	 * snapshot at the call, frozen for the rest of the chain: mutating the
	 * outer variable later (`k = 2`) changes nothing on any provider — mem,
	 * sync, knex, IDB and sheets all observe the frozen value (mem/sync freeze
	 * run closures at composition; knex/IDB/sheets lower bound identifiers to
	 * `?` parameters). A `bind` MUST precede its first use: parsing a free
	 * identifier with no active binding throws the free-identifier diagnostic
	 * with a "did you forget `.bind` before this operator?" hint.
	 *
	 * Lambda parameters shadow bind keys (standard JS scoping); the `lq`
	 * compiler rejects a bind key colliding with a visible range/`let` name.
	 * Shorthand (`.bind({ k })`) is the documented convention; aliasing
	 * (`.bind({ v: k })`) binds identically under its written key — the runtime
	 * object carries no spelling of how it was written. Typos fail at parse
	 * time with the free-identifier hint naming the missing key.
	 *
	 * Table roots forward to their provider pipeline: `table.bind({ k })`
	 * returns a bound queryable view (reads only — write targets stay tables).
	 */
	bind(
		values: Record<string, BindValue>
	): Async extends true ? Queryable<Entry> : SyncQueryable<Entry> {
		const q = this.queryable() as unknown as {
			bind(v: Record<string, BindValue>): unknown
		}
		return q.bind(values) as Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	}
	declare where: (
		p: Predicate<Entry>
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare select: <O>(s: (e: Entry) => O) => SameFlavor<Async, O>
	declare toArray: () => Await<Async, Entry[]>
	declare first: (p?: Predicate<Entry>) => Await<Async, Entry>
	declare firstOrDefault: (
		p?: Predicate<Entry> | null,
		d?: Entry | null
	) => Await<Async, Entry | null>
	declare single: (p?: Predicate<Entry>) => Await<Async, Entry>
	declare singleOrDefault: (
		p?: Predicate<Entry> | null,
		d?: Entry | null
	) => Await<Async, Entry | null>
	declare last: (p?: Predicate<Entry>) => Await<Async, Entry>
	declare lastOrDefault: (
		p?: Predicate<Entry> | null,
		d?: Entry | null
	) => Await<Async, Entry | null>
	declare elementAt: (i: number) => Await<Async, Entry>
	declare elementAtOrDefault: (i: number, d?: Entry | null) => Await<Async, Entry | null>
	declare any: (p?: Predicate<Entry>) => Await<Async, boolean>
	declare all: (p: Predicate<Entry>) => Await<Async, boolean>
	declare contains: (v: Entry) => Await<Async, boolean>
	declare sequenceEqual: (
		o: (Async extends true ? Queryable<Entry> : SyncQueryable<Entry>) | IterableRoot<Entry>
	) => Await<Async, boolean>
	declare unionBy: <K>(
		o: (Async extends true ? Queryable<Entry> : SyncQueryable<Entry>) | IterableRoot<Entry>,
		k: (e: Entry) => K
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare intersect: (
		o: (Async extends true ? Queryable<Entry> : SyncQueryable<Entry>) | IterableRoot<Entry>
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare intersectBy: <K>(
		o: (Async extends true ? Queryable<Entry> : SyncQueryable<Entry>) | IterableRoot<Entry>,
		k: (e: Entry) => K
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare except: (
		o: (Async extends true ? Queryable<Entry> : SyncQueryable<Entry>) | IterableRoot<Entry>
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare exceptBy: <K>(
		o: (Async extends true ? Queryable<Entry> : SyncQueryable<Entry>) | IterableRoot<Entry>,
		k: (e: Entry) => K
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare distinctBy: <K>(
		k: (e: Entry) => K
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare concat: (
		o: (Async extends true ? Queryable<Entry> : SyncQueryable<Entry>) | IterableRoot<Entry>
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare union: (
		o: (Async extends true ? Queryable<Entry> : SyncQueryable<Entry>) | IterableRoot<Entry>
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare groupJoin: <I, K, R>(
		i: SameFlavor<Async, I> | IterableRoot<I>,
		ok: (e: Entry) => K,
		ik: (x: I) => K,
		r: (o: Entry, g: SyncQueryable<I>) => R
	) => SameFlavor<Async, R>
	declare orderBy: (
		s: (e: Entry) => unknown
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare orderByDescending: (
		s: (e: Entry) => unknown
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare thenBy: (
		s: (e: Entry) => unknown
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare thenByDescending: (
		s: (e: Entry) => unknown
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare skip: (n: number) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare take: (n: number) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare distinct: () => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare reverse: () => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare append: (e: Entry) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare prepend: (e: Entry) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare skipWhile: (
		p: Predicate<Entry>
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare takeWhile: (
		p: Predicate<Entry>
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare skipLast: (n: number) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare takeLast: (n: number) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare chunk: (size: number) => SameFlavor<Async, Entry[]>
	declare zip: <Other, Result>(
		other: SyncQueryable<Other> | IterableRoot<Other>,
		selector: (a: Entry, b: Other) => Result
	) => SameFlavor<Async, Result>
	declare join: <I, K, R>(
		i: SameFlavor<Async, I> | IterableRoot<I>,
		ok: (e: Entry) => K,
		ik: (x: I) => K,
		r: (o: Entry, x: I | null) => R,
		m?: import('./join-spec').JoinMode
	) => SameFlavor<Async, R>
	declare groupBy: <K extends LxValue, R>(
		k: (e: Entry) => K,
		r: (key: K, es: SyncQueryable<Entry>) => R,
		having?: (key: K, es: SyncQueryable<Entry>) => boolean
	) => SameFlavor<Async, R>
	declare selectMany: <Output>(
		selector: (entry: Entry) => SyncQueryable<Output> | Output[] | Iterable<Output>
	) => SameFlavor<Async, Output>
	declare aggregateBy: <K, A>(
		k: (e: Entry) => K,
		s: A,
		f: (a: A, e: Entry) => A
	) => SameFlavor<Async, { key: K; value: A }>
	declare defaultIfEmpty: (
		d?: Entry
	) => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare order: () => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare orderDescending: () => Async extends true ? Queryable<Entry> : SyncQueryable<Entry>
	declare countBy: <K>(k: (e: Entry) => K) => SameFlavor<Async, { key: K; count: number }>
	declare toDictionary: <K, E = Entry>(
		k: (e: Entry) => K,
		e?: (x: Entry) => E
	) => Await<Async, Map<K, E>>
	declare toLookup: <K, E = Entry>(
		k: (e: Entry) => K,
		e?: (x: Entry) => E
	) => Await<Async, Map<K, E[]>>
	declare toHashSet: () => Await<Async, Set<Entry>>
	declare toList: () => Await<Async, Entry[]>
	declare cast: <O>(f: (e: Entry) => O) => SameFlavor<Async, O>
	declare ofType: <O extends Entry>(g: (e: Entry) => e is O) => SameFlavor<Async, O>
	declare count: (p?: Predicate<Entry>) => Await<Async, number>
	declare longCount: (p?: Predicate<Entry>) => Await<Async, number>
	declare sum: (s?: (e: Entry) => number) => Await<Async, number>
	declare avg: (s?: (e: Entry) => number) => Await<Async, number>
	declare average: (s?: (e: Entry) => number) => Await<Async, number>
	declare min: (s?: (e: Entry) => number) => Await<Async, number>
	declare max: (s?: (e: Entry) => number) => Await<Async, number>
	declare minBy: <K>(k: (e: Entry) => K) => Await<Async, Entry | null>
	declare maxBy: <K>(k: (e: Entry) => K) => Await<Async, Entry | null>
	declare aggregate: <A>(
		s: A,
		f: (a: A, e: Entry) => A,
		r?: (a: A) => unknown
	) => Await<Async, unknown>
}

const aQueryTableReadMethods = [
	...whereSelectMethods,
	toArrayMethod,
	...elementTerminalMethods,
	...setOpsMethods,
	groupJoinMethod,
	...orderPagingMethods,
	...sequenceMethods,
	...joinPairMethods,
	selectManyMethod,
	...writeTailMethods,
	countMethod,
	...aggregateTerminalMethods,
] as const

export abstract class ATable<Entry = object, Handle = unknown>
	extends AQueryTable<Entry, Handle, true>
	implements Queryable<Entry>
{
	abstract override readonly store: AStore<Handle>
	protected abstract queryable(): Queryable<Entry>
	toQueryable(): Queryable<Entry> {
		return this.queryable()
	}
	[Symbol.asyncIterator](): AsyncIterator<Entry, void, void> | AsyncGenerator<Entry, void, void> {
		return this.queryable()[Symbol.asyncIterator]()
	}
}
