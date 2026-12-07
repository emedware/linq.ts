import type { AExecutor, Match, Patch, WriteCommand } from './cud'
import type { LxValue } from './lx-types'
import type { IterableRoot, JoinKind, Predicate, QuerySource, SyncQuerySource } from './query'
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

export abstract class ATable<Entry extends object, Handle> implements QuerySource<Entry> {
	/** Capability brand (see {@link TABLE_SOURCE}). */
	readonly [TABLE_SOURCE] = true as const
	readonly entry?: Entry
	abstract readonly handle: Handle
	/**
	 * Owning executor. Plain tables bind to their store; transaction-bound
	 * roots reuse the base table's owner and redirect execution instead.
	 */
	abstract readonly owner: AExecutor<Handle>
	abstract readonly store: AStore<Handle>
	readonly isTransactionBound: boolean = false
	get executor(): AExecutor<Handle> {
		return this.store
	}
	protected abstract querySource(): QuerySource<Entry>
	toQuery(): QuerySource<Entry> {
		return this.querySource()
	}
	supportsReturning(): boolean {
		return this.executor.supportsWriteReturning()
	}
	executeCommand<S>(command: WriteCommand<NoInfer<Entry>, S>): Promise<number> {
		return this.executor.execute<Entry, S>(this, command)
	}
	executeCommandReturning<S>(command: WriteCommand<NoInfer<Entry>, S>): Promise<readonly Entry[]> {
		return this.executor.executeReturning<Entry, S>(this, command)
	}
	insert(rows: readonly Entry[]): Promise<number> {
		return this.executeCommand({ kind: 'insert', rows })
	}
	insertGet(rows: readonly Entry[]): Promise<readonly Entry[]> {
		return this.executeCommandReturning({ kind: 'insert', rows })
	}
	update(m: Match<Entry>, p: Patch<Entry>, o?: TableUpdateOptions): Promise<number> {
		return this.executeCommand({ ...o, kind: 'update', match: m, patch: p })
	}
	updateGet(m: Match<Entry>, p: Patch<Entry>, o?: TableUpdateOptions): Promise<readonly Entry[]> {
		return this.executeCommandReturning({ ...o, kind: 'update', match: m, patch: p })
	}
	delete(m: Match<Entry>, o?: TableDeleteOptions): Promise<number> {
		return this.executeCommand({ ...o, kind: 'delete', match: m })
	}
	deleteGet(m: Match<Entry>, o?: TableDeleteOptions): Promise<readonly Entry[]> {
		return this.executeCommandReturning({ ...o, kind: 'delete', match: m })
	}
	deleteFrom<S>(
		s: QuerySource<S>,
		m: (t: Entry, x: S) => boolean,
		o?: TableDeleteOptions
	): Promise<number> {
		return this.executeCommand({ ...o, kind: 'deleteFrom', source: s, match: m })
	}
	deleteFromGet<S>(
		s: QuerySource<S>,
		m: (t: Entry, x: S) => boolean,
		o?: TableDeleteOptions
	): Promise<readonly Entry[]> {
		return this.executeCommandReturning({ ...o, kind: 'deleteFrom', source: s, match: m })
	}
	upsert(m: Match<Entry>, i: Entry, p: Patch<Entry>): Promise<number> {
		return this.executeCommand({ kind: 'upsert', match: m, insert: i, patch: p })
	}
	upsertGet(m: Match<Entry>, i: Entry, p: Patch<Entry>): Promise<readonly Entry[]> {
		return this.executeCommandReturning({ kind: 'upsert', match: m, insert: i, patch: p })
	}
	mergeFrom<S>(
		s: QuerySource<S>,
		m: (t: Entry, x: S) => boolean,
		a: TableMergeActions<Entry, S>
	): Promise<number> {
		return this.executeCommand({ kind: 'mergeFrom', source: s, match: m, ...a })
	}
	mergeFromGet<S>(
		s: QuerySource<S>,
		m: (t: Entry, x: S) => boolean,
		a: TableMergeActions<Entry, S>
	): Promise<readonly Entry[]> {
		return this.executeCommandReturning({ kind: 'mergeFrom', source: s, match: m, ...a })
	}
	where(p: Predicate<Entry>): QuerySource<Entry> {
		return this.querySource().where(p)
	}
	select<O>(s: (e: Entry) => O): QuerySource<O> {
		return this.querySource().select(s)
	}
	toArray(): Promise<Entry[]> {
		return this.querySource().toArray()
	}
	[Symbol.asyncIterator](): AsyncIterator<Entry, void, void> | AsyncGenerator<Entry, void, void> {
		return this.querySource()[Symbol.asyncIterator]()
	}
	first(p?: Predicate<Entry>): Promise<Entry> {
		return this.querySource().first(p)
	}
	firstOrDefault(p?: Predicate<Entry> | null, d?: Entry | null): Promise<Entry | null> {
		return this.querySource().firstOrDefault(p, d)
	}
	single(p?: Predicate<Entry>): Promise<Entry> {
		return this.querySource().single(p)
	}
	singleOrDefault(p?: Predicate<Entry> | null, d?: Entry | null): Promise<Entry | null> {
		return this.querySource().singleOrDefault(p, d)
	}
	last(p?: Predicate<Entry>): Promise<Entry> {
		return this.querySource().last(p)
	}
	lastOrDefault(p?: Predicate<Entry> | null, d?: Entry | null): Promise<Entry | null> {
		return this.querySource().lastOrDefault(p, d)
	}
	elementAt(i: number): Promise<Entry> {
		return this.querySource().elementAt(i)
	}
	elementAtOrDefault(i: number, d?: Entry | null): Promise<Entry | null> {
		return this.querySource().elementAtOrDefault(i, d)
	}
	any(p?: Predicate<Entry>): Promise<boolean> {
		return this.querySource().any(p)
	}
	all(p: Predicate<Entry>): Promise<boolean> {
		return this.querySource().all(p)
	}
	contains(v: Entry): Promise<boolean> {
		return this.querySource().contains(v)
	}
	sequenceEqual(o: QuerySource<Entry> | IterableRoot<Entry>): Promise<boolean> {
		return this.querySource().sequenceEqual(o)
	}
	unionBy<K>(o: QuerySource<Entry> | IterableRoot<Entry>, k: (e: Entry) => K): QuerySource<Entry> {
		return this.querySource().unionBy(o, k)
	}
	intersect(o: QuerySource<Entry> | IterableRoot<Entry>): QuerySource<Entry> {
		return this.querySource().intersect(o)
	}
	intersectBy<K>(
		o: QuerySource<Entry> | IterableRoot<Entry>,
		k: (e: Entry) => K
	): QuerySource<Entry> {
		return this.querySource().intersectBy(o, k)
	}
	except(o: QuerySource<Entry> | IterableRoot<Entry>): QuerySource<Entry> {
		return this.querySource().except(o)
	}
	exceptBy<K>(o: QuerySource<Entry> | IterableRoot<Entry>, k: (e: Entry) => K): QuerySource<Entry> {
		return this.querySource().exceptBy(o, k)
	}
	distinctBy<K>(k: (e: Entry) => K): QuerySource<Entry> {
		return this.querySource().distinctBy(k)
	}
	concat(o: QuerySource<Entry> | IterableRoot<Entry>): QuerySource<Entry> {
		return this.querySource().concat(o)
	}
	union(o: QuerySource<Entry> | IterableRoot<Entry>): QuerySource<Entry> {
		return this.querySource().union(o)
	}
	groupJoin<I, K, R>(
		i: QuerySource<I> | IterableRoot<I>,
		ok: (e: Entry) => K,
		ik: (x: I) => K,
		r: (o: Entry, g: SyncQuerySource<I>) => R
	): QuerySource<R> {
		return this.querySource().groupJoin(i, ok, ik, r)
	}
	orderBy(s: (e: Entry) => unknown): QuerySource<Entry> {
		return this.querySource().orderBy(s)
	}
	orderByDescending(s: (e: Entry) => unknown): QuerySource<Entry> {
		return this.querySource().orderByDescending(s)
	}
	thenBy(s: (e: Entry) => unknown): QuerySource<Entry> {
		return this.querySource().thenBy(s)
	}
	thenByDescending(s: (e: Entry) => unknown): QuerySource<Entry> {
		return this.querySource().thenByDescending(s)
	}
	skip(n: number): QuerySource<Entry> {
		return this.querySource().skip(n)
	}
	take(n: number): QuerySource<Entry> {
		return this.querySource().take(n)
	}
	distinct(): QuerySource<Entry> {
		return this.querySource().distinct()
	}
	reverse(): QuerySource<Entry> {
		return (this.querySource() as QuerySource<Entry> & { reverse(): QuerySource<Entry> }).reverse()
	}
	join<I, K, R>(
		i: QuerySource<I> | IterableRoot<I>,
		ok: (e: Entry) => K,
		ik: (x: I) => K,
		r: (o: Entry, x: I | null) => R,
		m?: JoinKind
	): QuerySource<R> {
		return this.querySource().join(i, ok, ik, r, m)
	}
	groupBy<K extends LxValue, R>(
		k: (e: Entry) => K,
		r: (key: K, es: SyncQuerySource<Entry>) => R
	): QuerySource<R> {
		return this.querySource().groupBy(k, r)
	}
	aggregateBy<K, A>(
		k: (e: Entry) => K,
		s: A,
		f: (a: A, e: Entry) => A
	): QuerySource<{ key: K; value: A }> {
		return this.querySource().aggregateBy(k, s, f)
	}
	defaultIfEmpty(d?: Entry): QuerySource<Entry> {
		return this.querySource().defaultIfEmpty(d)
	}
	order(): QuerySource<Entry> {
		return this.querySource().order()
	}
	orderDescending(): QuerySource<Entry> {
		return this.querySource().orderDescending()
	}
	countBy<K>(k: (e: Entry) => K): QuerySource<{ key: K; count: number }> {
		return this.querySource().countBy(k)
	}
	toDictionary<K, E = Entry>(k: (e: Entry) => K, e?: (x: Entry) => E): Promise<Map<K, E>> {
		return this.querySource().toDictionary(k, e)
	}
	toLookup<K, E = Entry>(k: (e: Entry) => K, e?: (x: Entry) => E): Promise<Map<K, E[]>> {
		return this.querySource().toLookup(k, e)
	}
	toHashSet(): Promise<Set<Entry>> {
		return this.querySource().toHashSet()
	}
	toList(): Promise<Entry[]> {
		return this.querySource().toList()
	}
	cast<O>(f: (e: Entry) => O): QuerySource<O> {
		return this.querySource().cast(f)
	}
	ofType<O extends Entry>(g: (e: Entry) => e is O): QuerySource<O> {
		return this.querySource().ofType(g)
	}
	count(p?: Predicate<Entry>): Promise<number> {
		return this.querySource().count(p)
	}
	longCount(p?: Predicate<Entry>): Promise<number> {
		return this.querySource().longCount(p)
	}
	sum(s?: (e: Entry) => number): Promise<number> {
		return (this.querySource() as QuerySource<Entry>).sum(s as never)
	}
	avg(s?: (e: Entry) => number): Promise<number> {
		return (this.querySource() as QuerySource<Entry>).avg(s as never)
	}
	average(s?: (e: Entry) => number): Promise<number> {
		return (this.querySource() as QuerySource<Entry>).average(s as never)
	}
	min(s?: (e: Entry) => number): Promise<number> {
		return (this.querySource() as QuerySource<Entry>).min(s as never)
	}
	max(s?: (e: Entry) => number): Promise<number> {
		return (this.querySource() as QuerySource<Entry>).max(s as never)
	}
	minBy<K>(k: (e: Entry) => K): Promise<Entry | null> {
		return this.querySource().minBy(k)
	}
	maxBy<K>(k: (e: Entry) => K): Promise<Entry | null> {
		return this.querySource().maxBy(k)
	}
	aggregate<A>(s: A, f: (a: A, e: Entry) => A, r?: (a: A) => unknown): Promise<unknown> {
		return this.querySource().aggregate(s, f, r)
	}
}
