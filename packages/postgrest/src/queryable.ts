// PostgrestQueryable: immutable deferred queryable over one resource.
//
// Every operator clones the ordered pipeline; nothing executes until a
// terminal. Supported operators push down to PostgREST GET requests via
// the compiler in ./compile; everything else rejects explicitly (see the
// unsupported catalog). Cross-context joins route through core's opt-in
// resolver seam; same-context joins reject (no relationship embedding).

import {
	assertReadableQueryable,
	type Bindings,
	type BindValue,
	buildDictionary,
	buildHashSet,
	buildLookup,
	type DbObject,
	DbOperator,
	type DbValue,
	DbVariable,
	InvalidOperationException,
	type IterableRoot,
	type LxValue,
	MemQueryable,
	mergeBindings,
	normalizeOptionalPredicate,
	type Predicate,
	parseObject,
	parsePredicate,
	parseScalarLambda,
	parseValue,
	partialToDbValue,
	type Queryable,
	resolveCrossSourceJoin,
	type SyncQueryable,
	throwEmpty,
	throwMoreThanOne,
	throwOutOfRange,
	toBindings,
	unsupportedSequence,
	validateIndexArg,
} from '@linq.ts/core/provide'
import {
	assertFieldPath,
	buildRequestPlan,
	compileQuery,
	type PostgrestOp,
	type RequestPlan,
} from './compile'
import { UnsupportedPostgrestExpressionError } from './errors'
import type { PostgrestExecutor } from './executor'
import type { PostgrestResource } from './types'

const PROVIDER = 'PostgREST'

function requireQ<T>(q: PostgrestQueryable<T>): PostgrestQueryable<T> {
	return q
}

function unsupported(op: string): never {
	throw new UnsupportedPostgrestExpressionError(
		`${op}() is not supported on ${PROVIDER}: materialize with toArray() first and query the rows locally`
	)
}

function isEmptyError(e: unknown): boolean {
	return e instanceof InvalidOperationException && e.message.includes('no elements')
}
function isOutOfRangeError(e: unknown): boolean {
	return e instanceof InvalidOperationException && e.message.includes('out of range')
}

function parseSelect<Entry, Output>(
	selector: (entry: Entry) => Output,
	bindings: Bindings
): PostgrestOp {
	try {
		const parsed = parseObject(selector as (e: Entry) => Record<string, unknown>, bindings)
		return { kind: 'select', parsed: parsed as unknown as DbObject<unknown> }
	} catch (objErr) {
		try {
			const parsed = parseScalarLambda(selector, bindings)
			return { kind: 'selectScalar', parsed }
		} catch {
			throw new UnsupportedPostgrestExpressionError(
				`Unsupported PostgREST projection: ${(objErr as Error).message} Only flat field projections (with aliases) or a single flat field are translatable; computed or nested projections reject before requests.`
			)
		}
	}
}

function orderField(selector: unknown, bindings: Bindings): { field: string; parsed: DbValue } {
	const parsed = parseValue(selector as (e: never) => unknown, bindings)
	if (!(parsed instanceof DbVariable)) {
		throw new UnsupportedPostgrestExpressionError(
			`Unsupported PostgREST ordering ${describeValue(parsed)}: order by a flat column (e.g. (u) => u.age).`
		)
	}
	assertFieldPath(parsed.name)
	return { field: parsed.name, parsed }
}

function describeValue(v: DbValue): string {
	if (v instanceof DbVariable) return `column '${v.name}'`
	if (v instanceof DbOperator) return `operator '${v.operator}'`
	return 'a computed expression'
}

export class PostgrestQueryable<Entry> implements Queryable<Entry> {
	readonly owner: object
	private readonly bindings: Bindings
	constructor(
		private readonly executor: PostgrestExecutor,
		private readonly resource: string,
		private readonly decl: PostgrestResource | undefined,
		private readonly ops: PostgrestOp[] = [],
		bindings: Bindings = {},
		owner?: object,
		private readonly pageSize = 100,
		private readonly maxPages = 1000
	) {
		this.owner = owner ?? {}
		this.bindings = { ...bindings }
	}
	get __resource(): string {
		return this.resource
	}
	get __ops(): PostgrestOp[] {
		return [...this.ops]
	}
	get __executor(): PostgrestExecutor {
		return this.executor
	}
	bindingsOf(): Bindings {
		return { ...this.bindings }
	}
	private cloneWith(op: PostgrestOp): PostgrestQueryable<Entry> {
		return new PostgrestQueryable<Entry>(
			this.executor,
			this.resource,
			this.decl,
			[...this.ops, op],
			this.bindings,
			this.owner,
			this.pageSize,
			this.maxPages
		)
	}
	private cloneAs<Output>(ops: PostgrestOp[]): PostgrestQueryable<Output> {
		return new PostgrestQueryable<Output>(
			this.executor,
			this.resource,
			this.decl,
			ops,
			this.bindings,
			this.owner,
			this.pageSize,
			this.maxPages
		)
	}
	bind(values: Record<string, BindValue>): Queryable<Entry> {
		const next = toBindings(values as Record<string, unknown>)
		return new PostgrestQueryable<Entry>(
			this.executor,
			this.resource,
			this.decl,
			[...this.ops],
			mergeBindings(this.bindings, next),
			this.owner,
			this.pageSize,
			this.maxPages
		)
	}
	where(predicate: Predicate<Entry>): Queryable<Entry> {
		if (typeof predicate === 'function') {
			const parsed = parsePredicate(predicate as (e: Entry) => boolean, this.bindings)
			return this.cloneWith({ kind: 'where', parsed })
		}
		if (predicate !== null && typeof predicate === 'object') {
			const parsed = partialToDbValue(predicate as Partial<Entry>)
			return this.cloneWith({ kind: 'where', parsed })
		}
		throw new Error('where predicate must be a function or a partial object')
	}
	select<Output>(selector: (entry: Entry) => Output): Queryable<Output> {
		return this.cloneAs<Output>([...this.ops, parseSelect(selector, this.bindings)])
	}
	orderBy(selector: (entry: Entry) => any): Queryable<Entry> {
		const { field } = orderField(selector, this.bindings)
		return this.cloneWith({ kind: 'order', orders: [{ field, direction: 'asc' }] })
	}
	orderByDescending(selector: (entry: Entry) => any): Queryable<Entry> {
		const { field } = orderField(selector, this.bindings)
		return this.cloneWith({ kind: 'order', orders: [{ field, direction: 'desc' }] })
	}
	thenBy(selector: (entry: Entry) => any): Queryable<Entry> {
		const { field } = orderField(selector, this.bindings)
		return this.thenWith(field, 'asc')
	}
	thenByDescending(selector: (entry: Entry) => any): Queryable<Entry> {
		const { field } = orderField(selector, this.bindings)
		return this.thenWith(field, 'desc')
	}
	private thenWith(field: string, direction: 'asc' | 'desc'): Queryable<Entry> {
		const idx = this.ops.map((o) => o.kind).lastIndexOf('order')
		if (idx === -1) return this.cloneWith({ kind: 'order', orders: [{ field, direction }] })
		const last = this.ops[idx] as Extract<PostgrestOp, { kind: 'order' }>
		const ops = [
			...this.ops.slice(0, idx),
			{ kind: 'order', orders: [...last.orders, { field, direction }] } as PostgrestOp,
			...this.ops.slice(idx + 1),
		]
		return this.cloneAs<Entry>(ops)
	}
	skip(n: number): Queryable<Entry> {
		validateIndexArg('skip', n)
		return this.cloneWith({ kind: 'skip', n })
	}
	take(n: number): Queryable<Entry> {
		validateIndexArg('take', n)
		return this.cloneWith({ kind: 'take', n })
	}
	order(): Queryable<Entry> {
		throw new UnsupportedPostgrestExpressionError(
			'order() without a scalar selection is not supported on PostgREST: select a scalar field first (e.g. select((u) => u.age).order()), or materialize with toArray() first'
		)
	}
	orderDescending(): Queryable<Entry> {
		throw new UnsupportedPostgrestExpressionError(
			'orderDescending() without a scalar selection is not supported on PostgREST: select a scalar field first, or materialize with toArray() first'
		)
	}
	reverse(): Queryable<Entry> {
		const idx = this.ops.map((o) => o.kind).lastIndexOf('order')
		if (idx === -1) {
			throw new UnsupportedPostgrestExpressionError(
				'reverse() without ordering is not supported on PostgREST: add orderBy() first or materialize with toArray() first'
			)
		}
		const target = this.ops[idx] as Extract<PostgrestOp, { kind: 'order' }>
		const flipped = target.orders.map((o) => ({
			...o,
			direction: (o.direction === 'asc' ? 'desc' : 'asc') as 'asc' | 'desc',
		}))
		const ops = [
			...this.ops.slice(0, idx),
			{ kind: 'order', orders: flipped } as PostgrestOp,
			...this.ops.slice(idx + 1),
		]
		return this.cloneAs<Entry>(ops)
	}
	join<Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner>,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, inner: Inner | null) => Result,
		modeOrOptions?: import('@linq.ts/core/provide').JoinMode
	): Queryable<Result> {
		assertReadableQueryable(inner, 'join')
		if (inner instanceof PostgrestQueryable) {
			if ((inner as PostgrestQueryable<Inner>).__executor !== this.executor) {
				return resolveCrossSourceJoin<Entry, Inner, Key, Result>({
					outer: this,
					innerSource: inner,
					outerKey,
					innerKey,
					project: result,
					modeOrOptions,
					storePolicies: [{ owner: this.owner, policy: undefined }],
				})
			}
			throw new UnsupportedPostgrestExpressionError(
				'join() within one PostgREST endpoint is not supported: relationship embedding and server joins are out of scope for this provider. Use the opt-in cross-source resolver across endpoints/contexts, or materialize with toArray() first.'
			)
		}
		return resolveCrossSourceJoin<Entry, Inner, Key, Result>({
			outer: this,
			innerSource: inner as Queryable<Inner>,
			outerKey,
			innerKey,
			project: result,
			modeOrOptions,
			storePolicies: [{ owner: this.owner, policy: undefined }],
		})
	}
	groupJoin<Inner, Key, Result>(
		_inner: Queryable<Inner> | IterableRoot<Inner>,
		_outerKey: (entry: Entry) => Key,
		_innerKey: (inner: Inner) => Key,
		_result: (outer: Entry, group: SyncQueryable<Inner>) => Result
	): Queryable<Result> {
		return unsupported('groupJoin')
	}
	groupBy<Key extends LxValue, Result>(
		_keySelector: (entry: Entry) => Key,
		_resultSelector: (key: Key, entries: SyncQueryable<Entry>) => Result,
		_having?: (key: Key, entries: SyncQueryable<Entry>) => boolean
	): Queryable<Result> {
		return unsupported('groupBy')
	}
	append(_entry: Entry): Queryable<Entry> {
		return unsupportedSequence('append', PROVIDER)
	}
	prepend(_entry: Entry): Queryable<Entry> {
		return unsupportedSequence('prepend', PROVIDER)
	}
	skipWhile(_predicate: Predicate<Entry>): Queryable<Entry> {
		return unsupportedSequence('skipWhile', PROVIDER)
	}
	takeWhile(_predicate: Predicate<Entry>): Queryable<Entry> {
		return unsupportedSequence('takeWhile', PROVIDER)
	}
	skipLast(_n: number): Queryable<Entry> {
		return unsupportedSequence('skipLast', PROVIDER)
	}
	takeLast(_n: number): Queryable<Entry> {
		return unsupportedSequence('takeLast', PROVIDER)
	}
	chunk(_size: number): Queryable<Entry[]> {
		return unsupportedSequence('chunk', PROVIDER)
	}
	zip<Other, Result>(
		_other: SyncQueryable<Other> | IterableRoot<Other>,
		_selector: (a: Entry, b: Other) => Result
	): Queryable<Result> {
		return unsupportedSequence('zip', PROVIDER)
	}
	selectMany<Output>(
		_selector: (entry: Entry) => SyncQueryable<Output> | Output[] | Iterable<Output>
	): Queryable<Output> {
		return unsupported('selectMany')
	}
	aggregateBy<Key, Acc>(
		_k: (entry: Entry) => Key,
		_s: Acc,
		_f: (acc: Acc, entry: Entry) => Acc
	): Queryable<{ key: Key; value: Acc }> {
		return unsupported('aggregateBy')
	}
	defaultIfEmpty(_dft?: Entry): Queryable<Entry> {
		return unsupported('defaultIfEmpty')
	}
	distinct(): Queryable<Entry> {
		return unsupported('distinct')
	}
	distinctBy<Key>(_keySelector: (entry: Entry) => Key): Queryable<Entry> {
		return unsupported('distinctBy')
	}
	concat(_other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		return unsupported('concat')
	}
	union(_other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		return unsupported('union')
	}
	unionBy<Key>(
		_other: Queryable<Entry> | IterableRoot<Entry>,
		_keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		return unsupported('unionBy')
	}
	intersect(_other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		return unsupported('intersect')
	}
	intersectBy<Key>(
		_other: Queryable<Entry> | IterableRoot<Entry>,
		_keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		return unsupported('intersectBy')
	}
	except(_other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		return unsupported('except')
	}
	exceptBy<Key>(
		_other: Queryable<Entry> | IterableRoot<Entry>,
		_keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		return unsupported('exceptBy')
	}
	cast<Output>(fn: (entry: Entry) => Output): Queryable<Output> {
		const run = async (): Promise<Output[]> => {
			const rows = await this.toArray()
			return rows.map((r) => fn(r))
		}
		return clientRows(
			this.executor,
			this.resource,
			this.decl,
			run,
			this.owner,
			this.pageSize,
			this.maxPages
		) as unknown as Queryable<Output>
	}
	ofType<Output extends Entry>(guard: (entry: Entry) => entry is Output): Queryable<Output> {
		try {
			return this.where(guard as unknown as (e: Entry) => boolean) as unknown as Queryable<Output>
		} catch (e) {
			throw new UnsupportedPostgrestExpressionError(
				`ofType() guard is not translatable on PostgREST: ${(e as Error).message}. Materialize with toArray() first`
			)
		}
	}
	countBy<Key>(_keySelector: (entry: Entry) => Key): Queryable<{ key: Key; count: number }> {
		return unsupported('countBy')
	}
	toDictionary<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Promise<Map<Key, Element>> {
		return this.toArray().then((rows) => buildDictionary(rows, keySelector, elementSelector))
	}
	toLookup<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Promise<Map<Key, Element[]>> {
		return this.toArray().then((rows) => buildLookup(rows, keySelector, elementSelector))
	}
	toHashSet(): Promise<Set<Entry>> {
		return this.toArray().then((rows) => buildHashSet(rows) as Set<Entry>)
	}
	toList(): Promise<Entry[]> {
		return this.toArray()
	}
	async sequenceEqual(_other: Queryable<Entry> | IterableRoot<Entry>): Promise<boolean> {
		return unsupported('sequenceEqual')
	}
	async contains(_value: Entry): Promise<boolean> {
		return unsupported('contains')
	}
	/** Credential-free deferred request-plan inspection. Makes no requests. */
	toRequestPlan(terminal: RequestPlan['terminal'] = 'rows'): RequestPlan {
		const compiled = compileQuery(this.resource, this.decl, this.ops, {
			terminal: terminal === 'count' ? 'count' : 'rows',
		})
		return buildRequestPlan(compiled, terminal, this.pageSize, this.maxPages)
	}
	/** Alias kept for parity with other providers' plan inspection. */
	toQueryPlan(): RequestPlan[] {
		return [this.toRequestPlan('rows')]
	}
	private compileForTerminal(terminal: 'rows' | 'count') {
		return compileQuery(this.resource, this.decl, this.ops, { terminal })
	}
	private filtered(
		predicate: Predicate<Entry> | null | undefined,
		op: string
	): PostgrestQueryable<Entry> {
		const filter = normalizeOptionalPredicate(predicate, op)
		if (!filter) return this
		const parsed =
			typeof predicate === 'function'
				? parsePredicate(predicate as (e: Entry) => boolean, this.bindings)
				: partialToDbValue(predicate as Partial<Entry>)
		return this.cloneWith({ kind: 'where', parsed })
	}
	async toArray(): Promise<Entry[]> {
		const compiled = this.compileForTerminal('rows')
		if (compiled.take === 0) return []
		return this.executor.toArray<Entry>(compiled)
	}
	async *[Symbol.asyncIterator](): AsyncGenerator<Entry, void, void> {
		const compiled = this.compileForTerminal('rows')
		if (compiled.take === 0) return
		// fetchRows is an async generator: returning early from the consumer
		// closes this generator without issuing the next page.
		yield* this.executor.iterate<Entry>(compiled)
	}
	async first(predicate?: Predicate<Entry>): Promise<Entry> {
		const q = this.filtered(predicate, 'first')
		const compiled = q.compileForTerminal('rows')
		const rows = await q.executor.probe<Entry>(compiled, 1, compiled.skip)
		if (rows.length === 0) throwEmpty('first')
		return rows[0] as Entry
	}
	async firstOrDefault(
		predicate?: Predicate<Entry> | null,
		dft?: Entry | null
	): Promise<Entry | null> {
		try {
			return await this.first(predicate ?? undefined)
		} catch (e) {
			if (isEmptyError(e)) return dft ?? null
			throw e
		}
	}
	async single(predicate?: Predicate<Entry>): Promise<Entry> {
		const q = this.filtered(predicate, 'single')
		const compiled = q.compileForTerminal('rows')
		const rows = await q.executor.probe<Entry>(compiled, 2, compiled.skip)
		if (rows.length === 0) throwEmpty('single')
		if (rows.length > 1) throwMoreThanOne('single')
		return rows[0] as Entry
	}
	async singleOrDefault(
		predicate?: Predicate<Entry> | null,
		dft?: Entry | null
	): Promise<Entry | null> {
		try {
			return await this.single(predicate ?? undefined)
		} catch (e) {
			if (isEmptyError(e)) return dft ?? null
			throw e
		}
	}
	async last(predicate?: Predicate<Entry>): Promise<Entry> {
		const q = this.filtered(predicate, 'last')
		const rows = await q.toArray()
		if (rows.length === 0) throwEmpty('last')
		return rows[rows.length - 1] as Entry
	}
	async lastOrDefault(
		predicate?: Predicate<Entry> | null,
		dft?: Entry | null
	): Promise<Entry | null> {
		try {
			return await this.last(predicate ?? undefined)
		} catch (e) {
			if (isEmptyError(e)) return dft ?? null
			throw e
		}
	}
	async elementAt(index: number): Promise<Entry> {
		validateIndexArg('elementAt', index)
		const compiled = this.compileForTerminal('rows')
		const rows = await this.executor.probe<Entry>(compiled, 1, compiled.skip + index)
		if (rows.length === 0) throwOutOfRange(index)
		return rows[0] as Entry
	}
	async elementAtOrDefault(index: number, dft?: Entry | null): Promise<Entry | null> {
		try {
			return await this.elementAt(index)
		} catch (e) {
			if (isOutOfRangeError(e)) return dft ?? null
			throw e
		}
	}
	async any(predicate?: Predicate<Entry>): Promise<boolean> {
		const q = this.filtered(predicate, 'any')
		const compiled = q.compileForTerminal('rows')
		const rows = await q.executor.probe<Entry>(compiled, 1, compiled.skip)
		return rows.length > 0
	}
	async all(predicate: Predicate<Entry>): Promise<boolean> {
		if (typeof predicate !== 'function' && (predicate === null || typeof predicate !== 'object')) {
			throw new Error('all predicate must be a function or a partial object')
		}
		const parsed =
			typeof predicate === 'function'
				? parsePredicate(predicate as (e: Entry) => boolean, this.bindings)
				: partialToDbValue(predicate as Partial<Entry>)
		const negated = new DbOperator('!', parsed)
		const q = this.cloneWith({ kind: 'where', parsed: negated })
		const compiled = q.compileForTerminal('rows')
		const rows = await q.executor.probe<Entry>(compiled, 1, compiled.skip)
		return rows.length === 0
	}
	async count(predicate?: Predicate<Entry>): Promise<number> {
		const q = this.filtered(predicate, 'count')
		const compiled = q.compileForTerminal('count')
		return q.executor.count(compiled)
	}
	longCount(predicate?: Predicate<Entry>): Promise<number> {
		return this.count(predicate)
	}
	private unsupportedNumeric(op: string): never {
		throw new UnsupportedPostgrestExpressionError(
			`${op}() is not supported on PostgREST: server aggregates beyond exact count are out of scope. Materialize with toArray() first and compute locally, or use count().`
		)
	}
	sum(): Promise<number>
	sum(s: (entry: Entry) => number): Promise<number>
	sum(_s?: (entry: Entry) => number): Promise<number> {
		return this.unsupportedNumeric('sum')
	}
	avg(): Promise<number>
	avg(s: (entry: Entry) => number): Promise<number>
	avg(_s?: (entry: Entry) => number): Promise<number> {
		return this.unsupportedNumeric('avg')
	}
	average(): Promise<number>
	average(s: (entry: Entry) => number): Promise<number>
	average(_s?: (entry: Entry) => number): Promise<number> {
		return this.unsupportedNumeric('average')
	}
	min(): Promise<number>
	min(s: (entry: Entry) => number): Promise<number>
	min(_s?: (entry: Entry) => number): Promise<number> {
		return this.unsupportedNumeric('min')
	}
	max(): Promise<number>
	max(s: (entry: Entry) => number): Promise<number>
	max(_s?: (entry: Entry) => number): Promise<number> {
		return this.unsupportedNumeric('max')
	}
	async minBy(keySelector: (entry: Entry) => any): Promise<Entry | null> {
		const q = this.orderBy(keySelector)
		const rows = await (q as PostgrestQueryable<Entry>).take(1).toArray()
		return (rows[0] ?? null) as Entry | null
	}
	async maxBy(keySelector: (entry: Entry) => any): Promise<Entry | null> {
		const q = this.orderByDescending(keySelector)
		const rows = await (q as PostgrestQueryable<Entry>).take(1).toArray()
		return (rows[0] ?? null) as Entry | null
	}
	async aggregate<Acc>(
		seed: Acc,
		func: (acc: Acc, entry: Entry) => Acc,
		resultSelector?: (acc: Acc) => unknown
	): Promise<unknown> {
		const rows = await this.toArray()
		let acc = seed
		for (const r of rows) acc = func(acc, r)
		return resultSelector ? resultSelector(acc) : acc
	}
}

/**
 * Explicit local-materialization fallback used by `cast()`: rows are fetched
 * once through the normal paged read, then queried locally. This is the
 * documented escape hatch — never an implicit pushdown fallback.
 */
class PostgrestClientRows<T> implements Queryable<T> {
	readonly owner: object
	private cache: T[] | null = null
	private constructor(
		private readonly runRows: () => Promise<T[]>,
		owner: object
	) {
		this.owner = owner
		void requireQ
	}
	static fromRows<T>(runRows: () => Promise<T[]>, owner: object): PostgrestClientRows<T> {
		return new PostgrestClientRows<T>(runRows, owner)
	}
	private async rows(): Promise<T[]> {
		if (this.cache === null) this.cache = await this.runRows()
		return this.cache
	}
	private viaMem<R>(apply: (q: Queryable<T>) => Queryable<R>): Queryable<R> {
		return PostgrestClientRows.fromRows(
			async () =>
				apply(
					MemQueryable.from(await this.rows(), this.owner) as Queryable<T>
				).toArray() as Promise<R[]>,
			this.owner
		) as unknown as Queryable<R>
	}
	bind(_values: Record<string, BindValue>): Queryable<T> {
		throw new Error(
			'bind() after a client-side op is not supported on PostgREST: bind before materializing with toArray() first'
		)
	}
	where(_p: Predicate<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	select<O>(_s: (entry: T) => O): Queryable<O> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	async toArray(): Promise<T[]> {
		return this.rows()
	}
	async *[Symbol.asyncIterator](): AsyncGenerator<T, void, void> {
		for (const row of await this.rows()) yield row
	}
	async first(_p?: Predicate<T>): Promise<T> {
		const r = await this.rows()
		if ((r as unknown[]).length === 0) throwEmpty('first')
		return r[0] as T
	}
	firstOrDefault(p?: Predicate<T> | null, d?: T | null): Promise<T | null> {
		return this.first(p ?? undefined).then(
			(v) => v,
			(e: unknown) => {
				if (isEmptyError(e)) return d ?? null
				throw e
			}
		)
	}
	async single(_p?: Predicate<T>): Promise<T> {
		const r = await this.rows()
		if (r.length === 0) throwEmpty('single')
		if (r.length > 1) throwMoreThanOne('single')
		return r[0] as T
	}
	singleOrDefault(p?: Predicate<T> | null, d?: T | null): Promise<T | null> {
		return this.single(p ?? undefined).then(
			(v) => v,
			(e: unknown) => {
				if (isEmptyError(e)) return d ?? null
				throw e
			}
		)
	}
	async last(_p?: Predicate<T>): Promise<T> {
		const r = await this.rows()
		if (r.length === 0) throwEmpty('last')
		return r[r.length - 1] as T
	}
	lastOrDefault(p?: Predicate<T> | null, d?: T | null): Promise<T | null> {
		return this.last(p ?? undefined).then(
			(v) => v,
			(e: unknown) => {
				if (isEmptyError(e)) return d ?? null
				throw e
			}
		)
	}
	async elementAt(i: number): Promise<T> {
		const r = await this.rows()
		if (i < 0 || i >= r.length) throwOutOfRange(i)
		return r[i] as T
	}
	elementAtOrDefault(index: number, dft?: T | null): Promise<T | null> {
		return this.elementAt(index).then(
			(v) => v,
			(e: unknown) => {
				if (isOutOfRangeError(e)) return dft ?? null
				throw e
			}
		)
	}
	async any(_p?: Predicate<T>): Promise<boolean> {
		return (await this.rows()).length > 0
	}
	async all(_p: Predicate<T>): Promise<boolean> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	async contains(_v: T): Promise<boolean> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	async sequenceEqual(_o: Queryable<T> | IterableRoot<T>): Promise<boolean> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	unionBy<Key>(_o: Queryable<T> | IterableRoot<T>, _k: (e: T) => Key): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	intersect(_o: Queryable<T> | IterableRoot<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	intersectBy<Key>(_o: Queryable<T> | IterableRoot<T>, _k: (e: T) => Key): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	except(_o: Queryable<T> | IterableRoot<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	exceptBy<Key>(_o: Queryable<T> | IterableRoot<T>, _k: (e: T) => Key): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	distinctBy<Key>(_k: (e: T) => Key): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	concat(_o: Queryable<T> | IterableRoot<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	union(_o: Queryable<T> | IterableRoot<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	groupJoin<Inner, Key, Result>(
		_i: Queryable<Inner> | IterableRoot<Inner>,
		_ok: (e: T) => Key,
		_ik: (x: Inner) => Key,
		_r: (o: T, g: SyncQueryable<Inner>) => Result
	): Queryable<Result> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	orderBy(_s: (entry: T) => unknown): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	orderByDescending(_s: (entry: T) => unknown): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	thenBy(_s: (entry: T) => unknown): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	thenByDescending(_s: (entry: T) => unknown): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	skip(_n: number): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	take(_n: number): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	distinct(): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	reverse(): Queryable<T> {
		return this.viaMem((q) => q.reverse())
	}
	append(entry: T): Queryable<T> {
		return this.viaMem((q) => q.append(entry))
	}
	prepend(entry: T): Queryable<T> {
		return this.viaMem((q) => q.prepend(entry))
	}
	skipWhile(predicate: Predicate<T>): Queryable<T> {
		return this.viaMem((q) => q.skipWhile(predicate))
	}
	takeWhile(predicate: Predicate<T>): Queryable<T> {
		return this.viaMem((q) => q.takeWhile(predicate))
	}
	skipLast(n: number): Queryable<T> {
		return this.viaMem((q) => q.skipLast(n))
	}
	takeLast(n: number): Queryable<T> {
		return this.viaMem((q) => q.takeLast(n))
	}
	chunk(size: number): Queryable<T[]> {
		return this.viaMem((q) => q.chunk(size)) as unknown as Queryable<T[]>
	}
	zip<Other, Result>(
		other: SyncQueryable<Other> | IterableRoot<Other>,
		selector: (a: T, b: Other) => Result
	): Queryable<Result> {
		return this.viaMem((q) => q.zip(other, selector))
	}
	join<Inner, Key, Result>(
		_a: Queryable<Inner> | IterableRoot<Inner>,
		_b: (e: T) => Key,
		_c: (x: Inner) => Key,
		_d: (o: T, x: Inner | null) => Result,
		_m?: import('@linq.ts/core/provide').JoinMode
	): Queryable<Result> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	groupBy<Key extends LxValue, Result>(
		_k: (e: T) => Key,
		_r: (key: Key, es: SyncQueryable<T>) => Result
	): Queryable<Result> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	selectMany<Output>(
		selector: (entry: T) => SyncQueryable<Output> | Output[] | Iterable<Output>
	): Queryable<Output> {
		return this.viaMem((q) => q.selectMany(selector))
	}
	aggregateBy<Key, Acc>(
		_k: (e: T) => Key,
		_s: Acc,
		_f: (a: Acc, e: T) => Acc
	): Queryable<{ key: Key; value: Acc }> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	defaultIfEmpty(..._d: [T?]): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	order(): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	orderDescending(): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	countBy<Key>(_k: (e: T) => Key): Queryable<{ key: Key; count: number }> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	async toDictionary<Key, Element = T>(
		_k: (e: T) => Key,
		_e?: (x: T) => Element
	): Promise<Map<Key, Element>> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	async toLookup<Key, Element = T>(
		_k: (e: T) => Key,
		_e?: (x: T) => Element
	): Promise<Map<Key, Element[]>> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	async toHashSet(): Promise<Set<T>> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	async toList(): Promise<T[]> {
		return this.rows()
	}
	cast<O>(_fn: (e: T) => O): Queryable<O> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	ofType<O extends T>(_g: (e: T) => e is O): Queryable<O> {
		throw new Error(
			'chained ops after a client-side op are not supported on PostgREST: materialize with toArray() first'
		)
	}
	async count(_p?: Predicate<T>): Promise<number> {
		return (await this.rows()).length
	}
	async longCount(_p?: Predicate<T>): Promise<number> {
		return (await this.rows()).length
	}
	async sum(s?: (e: T) => number): Promise<number> {
		const r = await this.rows()
		const sel = (s ?? ((x: T) => x as unknown as number)) as (e: T) => number
		return r.reduce((a, x) => a + sel(x), 0)
	}
	async avg(s?: (e: T) => number): Promise<number> {
		const r = await this.rows()
		if (r.length === 0) throwEmpty('avg')
		const sel = (s ?? ((x: T) => x as unknown as number)) as (e: T) => number
		return r.reduce((a, x) => a + sel(x), 0) / r.length
	}
	async average(s?: (e: T) => number): Promise<number> {
		return this.avg(s)
	}
	async min(s?: (e: T) => number): Promise<number> {
		const r = await this.rows()
		if (r.length === 0) throwEmpty('min')
		const sel = (s ?? ((x: T) => x as unknown as number)) as (e: T) => number
		return r.reduce((a, x) => Math.min(a, sel(x)), Number.POSITIVE_INFINITY)
	}
	async max(s?: (e: T) => number): Promise<number> {
		const r = await this.rows()
		if (r.length === 0) throwEmpty('max')
		const sel = (s ?? ((x: T) => x as unknown as number)) as (e: T) => number
		return r.reduce((a, x) => Math.max(a, sel(x)), Number.NEGATIVE_INFINITY)
	}
	async minBy<K>(k: (e: T) => K): Promise<T | null> {
		const r = await this.rows()
		let best: T | null = null
		let bestK: K | null = null
		for (const row of r) {
			const v = k(row)
			if (best === null || (v as unknown as number) < (bestK as unknown as number)) {
				best = row
				bestK = v
			}
		}
		return best
	}
	async maxBy<K>(k: (e: T) => K): Promise<T | null> {
		const r = await this.rows()
		let best: T | null = null
		let bestK: K | null = null
		for (const row of r) {
			const v = k(row)
			if (best === null || (v as unknown as number) > (bestK as unknown as number)) {
				best = row
				bestK = v
			}
		}
		return best
	}
	async aggregate<A>(seed: A, f: (a: A, e: T) => A, rsel?: (a: A) => unknown): Promise<unknown> {
		const rows = await this.rows()
		let acc = seed
		for (const row of rows) acc = f(acc, row)
		return rsel ? rsel(acc) : acc
	}
}

function clientRows<T>(
	_executor: PostgrestExecutor,
	_resource: string,
	_decl: PostgrestResource | undefined,
	runRows: () => Promise<T[]>,
	owner: object,
	_pageSize: number,
	_maxPages: number
): PostgrestClientRows<T> {
	void _executor
	void _resource
	void _decl
	void _pageSize
	void _maxPages
	return PostgrestClientRows.fromRows(runRows, owner)
}
