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
import type {
	Await,
	IterableRoot,
	JoinKind,
	Predicate,
	QuerySource,
	SameFlavor,
	SyncQuerySource,
} from './query'
import type { AStore, TableDeleteOptions, TableMergeActions, TableUpdateOptions } from './store'

/**
 * Shared brand identifying table roots. A class carries the brand by
 * defining this property (or symbol key) — the {@link isTable} probe and
 * LQ write dispatch consult the brand rather than `instanceof`, so
 * imported/generated bundles and provider wrappers cooperate across
 * module copies.
 *
 * Third-party read sources simply lack the brand and keep existing behavior.
 * Regular `QuerySource` implementations MUST NOT define it.
 */
export const TABLE_SOURCE = Symbol.for('linq.ts/table-source')

/**
 * Whether `value` is a table root (brand probe, not `instanceof`).
 */
export function isTable(value: unknown): boolean {
	if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return false
	const marker = (value as Record<PropertyKey, unknown>)[TABLE_SOURCE]
	// Direct marker (own or inherited) wins.
	if (marker === true) return true
	if (marker !== undefined) return false
	// Provider wrappers forward the brand as an own or inherited boolean.
	return (value as { isTable?: unknown }).isTable === true
}

/**
 * Generic table base parameterized by `Async extends boolean`, following the
 * `QueryShape<Entry, Async, Self>` precedent. Holds the shared write surface —
 * brand, handle/owner/store wiring, `executeCommand` dispatch, and all 14
 * write verbs returning `Await<Async, …>` — so sync tables are a generic
 * instantiation, not a copied runner. Read delegation stays per flavor:
 * `ATable` (async `QuerySource`) and sync tables (sync `SyncQuerySource`)
 * each expose their flavor's read surface.
 */
export abstract class ATableBase<Entry extends object, Handle, Async extends boolean = true>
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
		return this.executor.execute<Entry, S>(
			this as unknown as WriteTarget<Entry, Handle, Async>,
			command
		)
	}
	executeCommandReturning<S>(
		command: WriteCommand<NoInfer<Entry>, S>
	): Await<Async, readonly Entry[]> {
		return this.executor.executeReturning<Entry, S>(
			this as unknown as WriteTarget<Entry, Handle, Async>,
			command
		)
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
 * full shared `QueryShape` surface with flavor-precise signatures —
 * `Await<Async, …>` terminals, `SameFlavor<Async, …>` combinators — and
 * implements each by delegating to a single flavor-erased `source()` view
 * (one localized `as` per body; `noExplicitAny` is off). Leaves only
 * flavor-specific members to subclasses: `ATable` keeps `querySource()`,
 * `toQuery()`, the async iterator, and the sync-memory-only stubs that the
 * shared surface excludes; `SyncMemTable` keeps `syncSource()`, the
 * `SyncQuerySource` memory-only extras, and the sync iterator.
 */
export abstract class AQueryTable<
	Entry extends object,
	Handle,
	Async extends boolean = true,
> extends ATableBase<Entry, Handle, Async> {
	/** Flavor pipeline both leaves provide (`querySource()` async, `syncSource()` sync). */
	protected abstract querySource(): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>
	/** Flavor-erased delegation view: one intersection covering both surfaces. */
	protected source(): QuerySource<Entry> & SyncQuerySource<Entry> {
		return this.querySource() as QuerySource<Entry> & SyncQuerySource<Entry>
	}
	where(p: Predicate<Entry>): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().where(p) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	select<O>(s: (e: Entry) => O): SameFlavor<Async, O> {
		return this.source().select(s) as SameFlavor<Async, O>
	}
	toArray(): Await<Async, Entry[]> {
		return this.source().toArray() as Await<Async, Entry[]>
	}
	first(p?: Predicate<Entry>): Await<Async, Entry> {
		return this.source().first(p) as Await<Async, Entry>
	}
	firstOrDefault(p?: Predicate<Entry> | null, d?: Entry | null): Await<Async, Entry | null> {
		return this.source().firstOrDefault(p, d) as Await<Async, Entry | null>
	}
	single(p?: Predicate<Entry>): Await<Async, Entry> {
		return this.source().single(p) as Await<Async, Entry>
	}
	singleOrDefault(p?: Predicate<Entry> | null, d?: Entry | null): Await<Async, Entry | null> {
		return this.source().singleOrDefault(p, d) as Await<Async, Entry | null>
	}
	last(p?: Predicate<Entry>): Await<Async, Entry> {
		return this.source().last(p) as Await<Async, Entry>
	}
	lastOrDefault(p?: Predicate<Entry> | null, d?: Entry | null): Await<Async, Entry | null> {
		return this.source().lastOrDefault(p, d) as Await<Async, Entry | null>
	}
	elementAt(i: number): Await<Async, Entry> {
		return this.source().elementAt(i) as Await<Async, Entry>
	}
	elementAtOrDefault(i: number, d?: Entry | null): Await<Async, Entry | null> {
		return this.source().elementAtOrDefault(i, d) as Await<Async, Entry | null>
	}
	any(p?: Predicate<Entry>): Await<Async, boolean> {
		return this.source().any(p) as Await<Async, boolean>
	}
	all(p: Predicate<Entry>): Await<Async, boolean> {
		return this.source().all(p) as Await<Async, boolean>
	}
	contains(v: Entry): Await<Async, boolean> {
		return this.source().contains(v) as Await<Async, boolean>
	}
	sequenceEqual(
		o: (Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>) | IterableRoot<Entry>
	): Await<Async, boolean> {
		return this.source().sequenceEqual(o as never) as Await<Async, boolean>
	}
	unionBy<K>(
		o: (Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>) | IterableRoot<Entry>,
		k: (e: Entry) => K
	): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().unionBy(o as never, k) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	intersect(
		o: (Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>) | IterableRoot<Entry>
	): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().intersect(o as never) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	intersectBy<K>(
		o: (Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>) | IterableRoot<Entry>,
		k: (e: Entry) => K
	): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().intersectBy(o as never, k) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	except(
		o: (Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>) | IterableRoot<Entry>
	): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().except(o as never) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	exceptBy<K>(
		o: (Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>) | IterableRoot<Entry>,
		k: (e: Entry) => K
	): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().exceptBy(o as never, k) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	distinctBy<K>(
		k: (e: Entry) => K
	): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().distinctBy(k) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	concat(
		o: (Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>) | IterableRoot<Entry>
	): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().concat(o as never) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	union(
		o: (Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>) | IterableRoot<Entry>
	): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().union(o as never) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	groupJoin<I, K, R>(
		i: SameFlavor<Async, I> | IterableRoot<I>,
		ok: (e: Entry) => K,
		ik: (x: I) => K,
		r: (o: Entry, g: SyncQuerySource<I>) => R
	): SameFlavor<Async, R> {
		return this.source().groupJoin(i as never, ok, ik, r as never) as SameFlavor<Async, R>
	}
	orderBy(
		s: (e: Entry) => unknown
	): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().orderBy(s) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	orderByDescending(
		s: (e: Entry) => unknown
	): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().orderByDescending(s) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	thenBy(
		s: (e: Entry) => unknown
	): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().thenBy(s) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	thenByDescending(
		s: (e: Entry) => unknown
	): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().thenByDescending(s) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	skip(n: number): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().skip(n) as Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>
	}
	take(n: number): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().take(n) as Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>
	}
	distinct(): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().distinct() as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	reverse(): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return (
			this.source() as QuerySource<Entry> & {
				reverse(): QuerySource<Entry> | SyncQuerySource<Entry>
			}
		).reverse() as Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>
	}
	join<I, K, R>(
		i: SameFlavor<Async, I> | IterableRoot<I>,
		ok: (e: Entry) => K,
		ik: (x: I) => K,
		r: (o: Entry, x: I | null) => R,
		m?: JoinKind
	): SameFlavor<Async, R> {
		return this.source().join(i as never, ok, ik, r as never, m) as SameFlavor<Async, R>
	}
	groupBy<K extends LxValue, R>(
		k: (e: Entry) => K,
		r: (key: K, es: SyncQuerySource<Entry>) => R
	): SameFlavor<Async, R> {
		return this.source().groupBy(k, r as never) as SameFlavor<Async, R>
	}
	aggregateBy<K, A>(
		k: (e: Entry) => K,
		s: A,
		f: (a: A, e: Entry) => A
	): SameFlavor<Async, { key: K; value: A }> {
		return this.source().aggregateBy(k, s, f) as SameFlavor<Async, { key: K; value: A }>
	}
	defaultIfEmpty(d?: Entry): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().defaultIfEmpty(d) as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	order(): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().order() as Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry>
	}
	orderDescending(): Async extends true ? QuerySource<Entry> : SyncQuerySource<Entry> {
		return this.source().orderDescending() as Async extends true
			? QuerySource<Entry>
			: SyncQuerySource<Entry>
	}
	countBy<K>(k: (e: Entry) => K): SameFlavor<Async, { key: K; count: number }> {
		return this.source().countBy(k) as SameFlavor<Async, { key: K; count: number }>
	}
	toDictionary<K, E = Entry>(k: (e: Entry) => K, e?: (x: Entry) => E): Await<Async, Map<K, E>> {
		return this.source().toDictionary(k, e) as Await<Async, Map<K, E>>
	}
	toLookup<K, E = Entry>(k: (e: Entry) => K, e?: (x: Entry) => E): Await<Async, Map<K, E[]>> {
		return this.source().toLookup(k, e) as Await<Async, Map<K, E[]>>
	}
	toHashSet(): Await<Async, Set<Entry>> {
		return this.source().toHashSet() as Await<Async, Set<Entry>>
	}
	toList(): Await<Async, Entry[]> {
		return this.source().toList() as Await<Async, Entry[]>
	}
	cast<O>(f: (e: Entry) => O): SameFlavor<Async, O> {
		return this.source().cast(f) as SameFlavor<Async, O>
	}
	ofType<O extends Entry>(g: (e: Entry) => e is O): SameFlavor<Async, O> {
		return this.source().ofType(g) as SameFlavor<Async, O>
	}
	count(p?: Predicate<Entry>): Await<Async, number> {
		return this.source().count(p) as Await<Async, number>
	}
	longCount(p?: Predicate<Entry>): Await<Async, number> {
		return this.source().longCount(p) as Await<Async, number>
	}
	sum(s?: (e: Entry) => number): Await<Async, number> {
		return this.source().sum(s as never) as Await<Async, number>
	}
	avg(s?: (e: Entry) => number): Await<Async, number> {
		return this.source().avg(s as never) as Await<Async, number>
	}
	average(s?: (e: Entry) => number): Await<Async, number> {
		return this.source().average(s as never) as Await<Async, number>
	}
	min(s?: (e: Entry) => number): Await<Async, number> {
		return this.source().min(s as never) as Await<Async, number>
	}
	max(s?: (e: Entry) => number): Await<Async, number> {
		return this.source().max(s as never) as Await<Async, number>
	}
	minBy<K>(k: (e: Entry) => K): Await<Async, Entry | null> {
		return this.source().minBy(k) as Await<Async, Entry | null>
	}
	maxBy<K>(k: (e: Entry) => K): Await<Async, Entry | null> {
		return this.source().maxBy(k) as Await<Async, Entry | null>
	}
	aggregate<A>(s: A, f: (a: A, e: Entry) => A, r?: (a: A) => unknown): Await<Async, unknown> {
		return this.source().aggregate(s, f, r) as Await<Async, unknown>
	}
}

export abstract class ATable<Entry extends object, Handle>
	extends AQueryTable<Entry, Handle, true>
	implements QuerySource<Entry>
{
	abstract override readonly store: AStore<Handle>
	protected abstract querySource(): QuerySource<Entry>
	toQuery(): QuerySource<Entry> {
		return this.querySource()
	}
	[Symbol.asyncIterator](): AsyncIterator<Entry, void, void> | AsyncGenerator<Entry, void, void> {
		return this.querySource()[Symbol.asyncIterator]()
	}
}
