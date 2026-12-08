import type { Await, IterableRoot, JoinKind, Predicate, Queryable, SyncQueryable } from './query'

/**
 * Shared marker identifying deferred write commands. A class carries the
 * marker by defining this property (or symbol key) — the {@link isWriteOnlyQueryable}
 * probe and {@link assertReadableQueryable} guard consult the marker rather than
 * `instanceof`, so imported/generated bundles and provider wrappers cooperate
 * across module copies.
 *
 * Third-party read sources simply lack the marker and keep existing behavior.
 * Regular `Queryable` implementations MUST NOT define it.
 */
export const WRITE_ONLY_QUERYABLE = Symbol.for('linq.ts/write-only-source')

/** Result mode selected by the first supported terminal on a write source. */
export type WriteResultMode = 'count' | 'rows'

/**
 * Pending per-command write options (task 3.2).
 *
 * Reuses the shared CUD option fields where supported: `expected: 'one'`
 * cardinality, `allowFullTable` whole-table opt-in — plus an open
 * `extra` record for provider/version fields (e.g. expected record versions
 * from the `add-versioned-cud` change). Unknown keys and unavailable fields
 * reject as explicit validation errors when configured via `writeOptions()`.
 */
export interface WriteCommandOptions {
	/** Cardinality contract for update/delete (`expected: 'one'` rejects 0 or 2+ matches). */
	expected?: 'one'
	/** Whole-table opt-in for predicate-free update/delete (never implied). */
	allowFullTable?: boolean
	/** Provider/version-specific fields, validated by the executing provider. */
	extra?: Record<string, unknown>
}

/** Pending-options box shared by `writeOptions()` and the write executor. */
export interface PendingWriteOptions {
	options: WriteCommandOptions | null
}

/**
 * Validate and normalize a `writeOptions()` argument.
 *
 * @throws when the value is not an object, carries unknown top-level keys,
 * or carries `expected`/`allowFullTable` of the wrong shape. Version fields
 * ride in `extra` and are validated by the executing provider at dispatch.
 */
export function normalizeWriteOptions(options: unknown): WriteCommandOptions {
	if (options == null || typeof options !== 'object' || Array.isArray(options)) {
		throw new Error(
			`writeOptions() requires an options object with 'expected' | 'allowFullTable' | 'extra' fields.`
		)
	}
	const known = new Set(['expected', 'allowFullTable', 'extra'])
	for (const key of Object.keys(options as Record<string, unknown>)) {
		if (!known.has(key)) {
			throw new Error(
				`writeOptions() unknown option '${key}': supported fields are 'expected' | 'allowFullTable' | 'extra'.`
			)
		}
	}
	const raw = options as Partial<WriteCommandOptions>
	if (raw.expected !== undefined && raw.expected !== 'one') {
		throw new Error(
			`writeOptions() 'expected' must be 'one' when supplied, got ${String(raw.expected)}.`
		)
	}
	if (raw.allowFullTable !== undefined && typeof raw.allowFullTable !== 'boolean') {
		throw new Error(`writeOptions() 'allowFullTable' must be a boolean when supplied.`)
	}
	if (raw.extra !== undefined) {
		if (raw.extra == null || typeof raw.extra !== 'object' || Array.isArray(raw.extra)) {
			throw new Error(
				`writeOptions() 'extra' must be a record of provider-specific fields when supplied.`
			)
		}
	}
	return {
		...(raw.expected !== undefined ? { expected: raw.expected } : {}),
		...(raw.allowFullTable !== undefined ? { allowFullTable: raw.allowFullTable } : {}),
		...(raw.extra !== undefined ? { extra: { ...(raw.extra as Record<string, unknown>) } } : {}),
	}
}

/** Executor for one deferred write command, flavored by `Async` (`Async=false` runs synchronously). */
export interface WriteExecutor<Entry, Async extends boolean = true> {
	/**
	 * Run the command, returning the affected count. Must not execute more
	 * than once per source instance — the source, not the executor, owns
	 * single-execution.
	 */
	runCount(): Await<Async, number>
	/**
	 * Run the command, returning affected snapshots. `rows` mode caches the
	 * snapshots for later count-from-length; `count` mode never captures them.
	 */
	runRows(): Await<Async, readonly Entry[]>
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

/**
 * Whether `value` is a deferred write command (marker probe, not `instanceof`).
 */
export function isWriteOnlyQueryable(value: unknown): boolean {
	if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return false
	const marker = (value as Record<PropertyKey, unknown>)[WRITE_ONLY_QUERYABLE]
	// Direct marker (own or inherited) wins.
	if (marker === true) return true
	if (marker !== undefined) return false
	// Provider wrappers forward the marker as an own or inherited boolean.
	return (value as { isWriteOnly?: unknown }).isWriteOnly === true
}

/**
 * Reject write-only sources at any read/source ingestion boundary. Runs
 * before structural `Queryable` detection, iterable probes, automatic
 * materialization, or empty-source short circuits.
 *
 * @param source - candidate source about to be consumed
 * @param op - operator name used in the thrown message (e.g. `'from'`)
 * @throws when `source` carries the write-only marker (fresh or completed)
 */
export function assertReadableQueryable(source: unknown, op: string): void {
	if (isWriteOnlyQueryable(source)) {
		throw new Error(
			`${op}() does not accept a write-only queryable: ` +
				`commands execute once via count()/toArray()/await, and their ` +
				`cached results (if any) cannot feed another query. ` +
				`Materialize rows explicitly (await cmd.toArray()) and pass the array instead.`
		)
	}
}

/**
 * Shared trap for write-only unsupported members: one thrower for both
 * `WriteOnlyQueryable` and `SyncWriteOnlyQueryable`, preserving each
 * flavor's byte-identical message (async mentions `await`, sync does not).
 * The per-member stub methods stay — the `Queryable`/`SyncQueryable`
 * interfaces require them — but every stub funnels through this single
 * function instead of duplicating the message template per class.
 */
export function throwWriteOnlyUnsupported(op: string, flavor: 'async' | 'sync'): never {
	throw new Error(
		`${op} is not supported on a write-only queryable: ` +
			(flavor === 'async'
				? `consume it with count(), toArray(), or await (affected count).`
				: `consume it with count() or toArray() (affected count/rows).`)
	)
}

/** Shared result-mode rejection: rows requested after count mode captured no snapshots. */
export function throwRowsAfterCount(): never {
	throw new Error(
		`toArray() after count() is not supported on a write-only queryable: ` +
			`count mode captures no row snapshots. Consume a new command for rows.`
	)
}

/** Shared predicate rejection: write commands count affected rows, never filter them. */
export function throwWriteCountPredicate(): never {
	throw new Error(
		`count(predicate) is not supported on a write-only queryable: ` +
			`the command already counted its affected rows; pass no predicate.`
	)
}

export function cloneSnapshot<Entry>(row: Entry): Entry {
	if (row !== null && typeof row === 'object') {
		const sc = (globalThis as { structuredClone?: <T>(value: T) => T }).structuredClone
		if (typeof sc === 'function') {
			try {
				return sc(row)
			} catch {
				// fall through to JSON clone
			}
		}
		return JSON.parse(JSON.stringify(row)) as Entry
	}
	return row
}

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
	where(_predicate: Predicate<Entry>): Queryable<Entry> {
		return this.unsupported('where')
	}
	select<Output>(_selector: (entry: Entry) => Output): Queryable<Output> {
		return this.unsupported('select')
	}
	first(_predicate?: Predicate<Entry>): Promise<Entry> {
		throw this.unsupported('first')
	}
	firstOrDefault(_predicate?: Predicate<Entry> | null, _dft?: Entry | null): Promise<Entry | null> {
		throw this.unsupported('firstOrDefault')
	}
	single(_predicate?: Predicate<Entry>): Promise<Entry> {
		throw this.unsupported('single')
	}
	singleOrDefault(
		_predicate?: Predicate<Entry> | null,
		_dft?: Entry | null
	): Promise<Entry | null> {
		throw this.unsupported('singleOrDefault')
	}
	last(_predicate?: Predicate<Entry>): Promise<Entry> {
		throw this.unsupported('last')
	}
	lastOrDefault(_predicate?: Predicate<Entry> | null, _dft?: Entry | null): Promise<Entry | null> {
		throw this.unsupported('lastOrDefault')
	}
	elementAt(_index: number): Promise<Entry> {
		throw this.unsupported('elementAt')
	}
	elementAtOrDefault(_index: number, _dft?: Entry | null): Promise<Entry | null> {
		throw this.unsupported('elementAtOrDefault')
	}
	any(_predicate?: Predicate<Entry>): Promise<boolean> {
		throw this.unsupported('any')
	}
	all(_predicate: Predicate<Entry>): Promise<boolean> {
		throw this.unsupported('all')
	}
	contains(_value: Entry): Promise<boolean> {
		throw this.unsupported('contains')
	}
	sequenceEqual(_other: Queryable<Entry> | IterableRoot<Entry>): Promise<boolean> {
		throw this.unsupported('sequenceEqual')
	}
	unionBy<Key>(
		_other: Queryable<Entry> | IterableRoot<Entry>,
		_keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		return this.unsupported('unionBy')
	}
	intersect(_other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		return this.unsupported('intersect')
	}
	intersectBy<Key>(
		_other: Queryable<Entry> | IterableRoot<Entry>,
		_keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		return this.unsupported('intersectBy')
	}
	except(_other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		return this.unsupported('except')
	}
	exceptBy<Key>(
		_other: Queryable<Entry> | IterableRoot<Entry>,
		_keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		return this.unsupported('exceptBy')
	}
	distinctBy<Key>(_keySelector: (entry: Entry) => Key): Queryable<Entry> {
		return this.unsupported('distinctBy')
	}
	concat(_other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		return this.unsupported('concat')
	}
	union(_other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		return this.unsupported('union')
	}
	groupJoin<Inner, Key, Result>(
		_inner: Queryable<Inner> | IterableRoot<Inner>,
		_outerKey: (entry: Entry) => Key,
		_innerKey: (inner: Inner) => Key,
		_result: (outer: Entry, group: SyncQueryable<Inner>) => Result
	): Queryable<Result> {
		return this.unsupported('groupJoin')
	}
	selectMany<Output>(
		_selector: (entry: Entry) => SyncQueryable<Output> | Output[] | Iterable<Output>
	): Queryable<Output> {
		return this.unsupported('selectMany')
	}
	orderBy(_selector: (entry: Entry) => unknown): Queryable<Entry> {
		return this.unsupported('orderBy')
	}
	orderByDescending(_selector: (entry: Entry) => unknown): Queryable<Entry> {
		return this.unsupported('orderByDescending')
	}
	thenBy(_selector: (entry: Entry) => unknown): Queryable<Entry> {
		return this.unsupported('thenBy')
	}
	thenByDescending(_selector: (entry: Entry) => unknown): Queryable<Entry> {
		return this.unsupported('thenByDescending')
	}
	skip(_n: number): Queryable<Entry> {
		return this.unsupported('skip')
	}
	take(_n: number): Queryable<Entry> {
		return this.unsupported('take')
	}
	distinct(): Queryable<Entry> {
		return this.unsupported('distinct')
	}
	join<Inner, Key, Result>(
		_inner: Queryable<Inner> | IterableRoot<Inner>,
		_outerKey: (entry: Entry) => Key,
		_innerKey: (inner: Inner) => Key,
		_result: (outer: Entry, inner: Inner | null) => Result,
		_mode?: JoinKind
	): Queryable<Result> {
		return this.unsupported('join')
	}
	groupBy<Key, Result>(
		_keySelector: (entry: Entry) => Key,
		_resultSelector: (key: Key, entries: SyncQueryable<Entry>) => Result
	): Queryable<Result> {
		return this.unsupported('groupBy')
	}
	aggregateBy<Key, Acc>(
		_keySelector: (entry: Entry) => Key,
		_seed: Acc,
		_func: (acc: Acc, entry: Entry) => Acc
	): Queryable<{ key: Key; value: Acc }> {
		return this.unsupported('aggregateBy')
	}
	defaultIfEmpty(_dft?: Entry): Queryable<Entry> {
		return this.unsupported('defaultIfEmpty')
	}
	order(): Queryable<Entry> {
		return this.unsupported('order')
	}
	orderDescending(): Queryable<Entry> {
		return this.unsupported('orderDescending')
	}
	countBy<Key>(_keySelector: (entry: Entry) => Key): Queryable<{ key: Key; count: number }> {
		return this.unsupported('countBy')
	}
	toDictionary<Key, Element = Entry>(
		_keySelector: (entry: Entry) => Key,
		_elementSelector?: (entry: Entry) => Element
	): Promise<Map<Key, Element>> {
		throw this.unsupported('toDictionary')
	}
	toLookup<Key, Element = Entry>(
		_keySelector: (entry: Entry) => Key,
		_elementSelector?: (entry: Entry) => Element
	): Promise<Map<Key, Element[]>> {
		throw this.unsupported('toLookup')
	}
	toHashSet(): Promise<Set<Entry>> {
		throw this.unsupported('toHashSet')
	}
	toList(): Promise<Entry[]> {
		throw this.unsupported('toList')
	}
	cast<Output>(_fn: (entry: Entry) => Output): Queryable<Output> {
		return this.unsupported('cast')
	}
	ofType<Output extends Entry>(_guard: (entry: Entry) => entry is Output): Queryable<Output> {
		return this.unsupported('ofType')
	}
	longCount(_predicate?: Predicate<Entry>): Promise<number> {
		throw this.unsupported('longCount')
	}
	sum(): Promise<number>
	sum(_selector: (entry: Entry) => number): Promise<number>
	sum(_selector?: (entry: Entry) => number): Promise<number> {
		throw this.unsupported('sum')
	}
	avg(): Promise<number>
	avg(_selector: (entry: Entry) => number): Promise<number>
	avg(_selector?: (entry: Entry) => number): Promise<number> {
		throw this.unsupported('avg')
	}
	average(): Promise<number>
	average(_selector: (entry: Entry) => number): Promise<number>
	average(_selector?: (entry: Entry) => number): Promise<number> {
		throw this.unsupported('average')
	}
	min(): Promise<number>
	min(_selector: (entry: Entry) => number): Promise<number>
	min(_selector?: (entry: Entry) => number): Promise<number> {
		throw this.unsupported('min')
	}
	max(): Promise<number>
	max(_selector: (entry: Entry) => number): Promise<number>
	max(_selector?: (entry: Entry) => number): Promise<number> {
		throw this.unsupported('max')
	}
	minBy<Key>(_keySelector: (entry: Entry) => Key): Promise<Entry | null> {
		throw this.unsupported('minBy')
	}
	maxBy<Key>(_keySelector: (entry: Entry) => Key): Promise<Entry | null> {
		throw this.unsupported('maxBy')
	}
	aggregate<Acc>(
		_seed: Acc,
		_func: (acc: Acc, entry: Entry) => Acc,
		_resultSelector?: (acc: Acc) => unknown
	): Promise<unknown> {
		throw this.unsupported('aggregate')
	}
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
	where(_predicate: Predicate<Entry>): SyncQueryable<Entry> {
		return this.unsupported('where')
	}
	select<Output>(_selector: (entry: Entry) => Output): SyncQueryable<Output> {
		return this.unsupported('select')
	}
	reverse(): SyncQueryable<Entry> {
		return this.unsupported('reverse')
	}
	append(_entry: Entry): SyncQueryable<Entry> {
		return this.unsupported('append')
	}
	prepend(_entry: Entry): SyncQueryable<Entry> {
		return this.unsupported('prepend')
	}
	skipWhile(_predicate: Predicate<Entry>): SyncQueryable<Entry> {
		return this.unsupported('skipWhile')
	}
	takeWhile(_predicate: Predicate<Entry>): SyncQueryable<Entry> {
		return this.unsupported('takeWhile')
	}
	skipLast(_n: number): SyncQueryable<Entry> {
		return this.unsupported('skipLast')
	}
	takeLast(_n: number): SyncQueryable<Entry> {
		return this.unsupported('takeLast')
	}
	chunk(_size: number): SyncQueryable<Entry[]> {
		return this.unsupported('chunk')
	}
	zip<Other, Result>(
		_other: SyncQueryable<Other> | IterableRoot<Other>,
		_selector: (a: Entry, b: Other) => Result
	): SyncQueryable<Result> {
		return this.unsupported('zip')
	}
	first(_predicate?: Predicate<Entry>): Entry {
		throw this.unsupported('first')
	}
	firstOrDefault(_predicate?: Predicate<Entry> | null, _dft?: Entry | null): Entry | null {
		throw this.unsupported('firstOrDefault')
	}
	single(_predicate?: Predicate<Entry>): Entry {
		throw this.unsupported('single')
	}
	singleOrDefault(_predicate?: Predicate<Entry> | null, _dft?: Entry | null): Entry | null {
		throw this.unsupported('singleOrDefault')
	}
	last(_predicate?: Predicate<Entry>): Entry {
		throw this.unsupported('last')
	}
	lastOrDefault(_predicate?: Predicate<Entry> | null, _dft?: Entry | null): Entry | null {
		throw this.unsupported('lastOrDefault')
	}
	elementAt(_index: number): Entry {
		throw this.unsupported('elementAt')
	}
	elementAtOrDefault(_index: number, _dft?: Entry | null): Entry | null {
		throw this.unsupported('elementAtOrDefault')
	}
	any(_predicate?: Predicate<Entry>): boolean {
		throw this.unsupported('any')
	}
	all(_predicate: Predicate<Entry>): boolean {
		throw this.unsupported('all')
	}
	contains(_value: Entry): boolean {
		throw this.unsupported('contains')
	}
	sequenceEqual(_other: SyncQueryable<Entry> | IterableRoot<Entry>): boolean {
		throw this.unsupported('sequenceEqual')
	}
	unionBy<Key>(
		_other: SyncQueryable<Entry> | IterableRoot<Entry>,
		_keySelector: (entry: Entry) => Key
	): SyncQueryable<Entry> {
		return this.unsupported('unionBy')
	}
	intersect(_other: SyncQueryable<Entry> | IterableRoot<Entry>): SyncQueryable<Entry> {
		return this.unsupported('intersect')
	}
	intersectBy<Key>(
		_other: SyncQueryable<Entry> | IterableRoot<Entry>,
		_keySelector: (entry: Entry) => Key
	): SyncQueryable<Entry> {
		return this.unsupported('intersectBy')
	}
	except(_other: SyncQueryable<Entry> | IterableRoot<Entry>): SyncQueryable<Entry> {
		return this.unsupported('except')
	}
	exceptBy<Key>(
		_other: SyncQueryable<Entry> | IterableRoot<Entry>,
		_keySelector: (entry: Entry) => Key
	): SyncQueryable<Entry> {
		return this.unsupported('exceptBy')
	}
	distinctBy<Key>(_keySelector: (entry: Entry) => Key): SyncQueryable<Entry> {
		return this.unsupported('distinctBy')
	}
	concat(_other: SyncQueryable<Entry> | IterableRoot<Entry>): SyncQueryable<Entry> {
		return this.unsupported('concat')
	}
	union(_other: SyncQueryable<Entry> | IterableRoot<Entry>): SyncQueryable<Entry> {
		return this.unsupported('union')
	}
	groupJoin<Inner, Key, Result>(
		_inner: SyncQueryable<Inner> | IterableRoot<Inner>,
		_outerKey: (entry: Entry) => Key,
		_innerKey: (inner: Inner) => Key,
		_result: (outer: Entry, group: SyncQueryable<Inner>) => Result
	): SyncQueryable<Result> {
		return this.unsupported('groupJoin')
	}
	orderBy(_selector: (entry: Entry) => unknown): SyncQueryable<Entry> {
		return this.unsupported('orderBy')
	}
	orderByDescending(_selector: (entry: Entry) => unknown): SyncQueryable<Entry> {
		return this.unsupported('orderByDescending')
	}
	thenBy(_selector: (entry: Entry) => unknown): SyncQueryable<Entry> {
		return this.unsupported('thenBy')
	}
	thenByDescending(_selector: (entry: Entry) => unknown): SyncQueryable<Entry> {
		return this.unsupported('thenByDescending')
	}
	skip(_n: number): SyncQueryable<Entry> {
		return this.unsupported('skip')
	}
	take(_n: number): SyncQueryable<Entry> {
		return this.unsupported('take')
	}
	distinct(): SyncQueryable<Entry> {
		return this.unsupported('distinct')
	}
	join<Inner, Key, Result>(
		_inner: SyncQueryable<Inner> | IterableRoot<Inner>,
		_outerKey: (entry: Entry) => Key,
		_innerKey: (inner: Inner) => Key,
		_result: (outer: Entry, inner: Inner | null) => Result,
		_mode?: JoinKind
	): SyncQueryable<Result> {
		return this.unsupported('join')
	}
	groupBy<Key, Result>(
		_keySelector: (entry: Entry) => Key,
		_resultSelector: (key: Key, entries: SyncQueryable<Entry>) => Result
	): SyncQueryable<Result> {
		return this.unsupported('groupBy')
	}
	aggregateBy<Key, Acc>(
		_keySelector: (entry: Entry) => Key,
		_seed: Acc,
		_func: (acc: Acc, entry: Entry) => Acc
	): SyncQueryable<{ key: Key; value: Acc }> {
		return this.unsupported('aggregateBy')
	}
	defaultIfEmpty(_dft?: Entry): SyncQueryable<Entry> {
		return this.unsupported('defaultIfEmpty')
	}
	order(): SyncQueryable<Entry> {
		return this.unsupported('order')
	}
	orderDescending(): SyncQueryable<Entry> {
		return this.unsupported('orderDescending')
	}
	countBy<Key>(_keySelector: (entry: Entry) => Key): SyncQueryable<{ key: Key; count: number }> {
		return this.unsupported('countBy')
	}
	toDictionary<Key, Element = Entry>(
		_keySelector: (entry: Entry) => Key,
		_elementSelector?: (entry: Entry) => Element
	): Map<Key, Element> {
		throw this.unsupported('toDictionary')
	}
	toLookup<Key, Element = Entry>(
		_keySelector: (entry: Entry) => Key,
		_elementSelector?: (entry: Entry) => Element
	): Map<Key, Element[]> {
		throw this.unsupported('toLookup')
	}
	toHashSet(): Set<Entry> {
		throw this.unsupported('toHashSet')
	}
	toList(): Entry[] {
		throw this.unsupported('toList')
	}
	cast<Output>(_fn: (entry: Entry) => Output): SyncQueryable<Output> {
		return this.unsupported('cast')
	}
	ofType<Output extends Entry>(_guard: (entry: Entry) => entry is Output): SyncQueryable<Output> {
		return this.unsupported('ofType')
	}
	longCount(_predicate?: Predicate<Entry>): number {
		throw this.unsupported('longCount')
	}
	sum(): number
	sum(_selector: (entry: Entry) => number): number
	sum(_selector?: (entry: Entry) => number): number {
		throw this.unsupported('sum')
	}
	avg(): number
	avg(_selector: (entry: Entry) => number): number
	avg(_selector?: (entry: Entry) => number): number {
		throw this.unsupported('avg')
	}
	average(): number
	average(_selector: (entry: Entry) => number): number
	average(_selector?: (entry: Entry) => number): number {
		throw this.unsupported('average')
	}
	min(): number
	min(_selector: (entry: Entry) => number): number
	min(_selector?: (entry: Entry) => number): number {
		throw this.unsupported('min')
	}
	max(): number
	max(_selector: (entry: Entry) => number): number
	max(_selector?: (entry: Entry) => number): number {
		throw this.unsupported('max')
	}
	minBy<Key>(_keySelector: (entry: Entry) => Key): Entry | null {
		throw this.unsupported('minBy')
	}
	maxBy<Key>(_keySelector: (entry: Entry) => Key): Entry | null {
		throw this.unsupported('maxBy')
	}
	aggregate<Acc>(
		_seed: Acc,
		_func: (acc: Acc, entry: Entry) => Acc,
		_resultSelector?: (acc: Acc) => unknown
	): unknown {
		throw this.unsupported('aggregate')
	}
	// Non-generator sync-iterator member: must throw without executing.
	// biome-ignore lint/correctness/useYield: intentional never-yielding iterator — all write-only iteration must throw without executing.
	*[Symbol.iterator](): Generator<Entry, void, void> {
		throw this.unsupported('iteration')
	}
}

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
