// MongoQueryable: immutable deferred queryable over one collection.
//
// Every operator clones the ordered pipeline nodes; nothing executes until
// a terminal. Terminals create fresh aggregate-cursor reads; iteration
// closes provider-created cursors on return, errors, and cancellation.
// Cross-context joins route through the opt-in resolver; same-database
// same-context joins use $lookup with composed inner pipelines.
import {
	assertReadableQueryable,
	type Bindings,
	type BindValue,
	buildDictionary,
	buildHashSet,
	buildLookup,
	DbAtom,
	DbObject,
	DbOperator,
	type DbValue,
	DbVariable,
	DirectQueryable,
	elementAtOrDefaultImpl,
	firstOrDefaultImpl,
	freezeLambda,
	type IterableRoot,
	type LxValue,
	lastOrDefaultImpl,
	MemQueryable,
	mergeBindings,
	normalizeJoinMode,
	normalizeOptionalPredicate,
	type Predicate,
	parseGroupPredicate,
	parseGroupResult,
	parseJoinResult,
	parseObject,
	parsePredicate,
	parseScalarLambda,
	parseValue,
	partialToDbValue,
	type Queryable,
	resolveCrossSourceJoin,
	type SyncQueryable,
	singleOrDefaultImpl,
	throwEmpty,
	throwMoreThanOne,
	throwOutOfRange,
	toBindings,
	unsupportedSequence,
	validateIndexArg,
} from '@linq.ts/core/provide'
import { type CompileInput, compilePipeline } from './compile'
import { applyCodecs, decodeTerminal } from './decode'
import { wrapGuardError } from './guards'
import type { Document, MongoCollectionLike, MongoDbLike } from './mongo-types'
import type { PipelineOp } from './pipeline'
import type { MongoCodecs } from './provider-options'

export interface MongoExecCtx {
	db: MongoDbLike
	collection: string
	schema: Record<string, { kind: 'number' | 'string' | 'boolean'; nullable?: boolean }> | undefined
	codecs: MongoCodecs | undefined
	owner: object
	dbIdentity: MongoDbLike
}
function isMongoQueryable<Inner>(other: unknown): other is MongoQueryable<Inner> {
	return other instanceof MongoQueryable
}
function isAsyncQueryable<Inner>(other: unknown): other is Queryable<Inner> {
	return (
		other != null &&
		typeof (other as Queryable<Inner>).toArray === 'function' &&
		typeof (other as Iterable<Inner>)[Symbol.iterator] !== 'function'
	)
}
export class MongoQueryable<Entry> implements Queryable<Entry> {
	readonly owner: object
	private readonly bindings: Bindings
	constructor(
		private readonly exec: MongoExecCtx,
		private readonly ops: PipelineOp[] = [],
		bindings: Bindings = {},
		owner?: object
	) {
		this.owner = owner ?? exec.owner
		this.bindings = { ...bindings }
	}
	get __collection(): string {
		return this.exec.collection
	}
	get __ops(): PipelineOp[] {
		return [...this.ops]
	}
	get __schema(): CompileInput['schema'] {
		return this.exec.schema
	}
	get __db(): MongoDbLike {
		return this.exec.db
	}
	/** @internal Structural seam for $lookup composition (same shape the compiler reads). */
	get __inner(): { __ops: PipelineOp[]; __collection: string; __schema: CompileInput['schema'] } {
		return { __ops: [...this.ops], __collection: this.exec.collection, __schema: this.exec.schema }
	}
	private cloneWith(op: PipelineOp): MongoQueryable<Entry> {
		return new MongoQueryable<Entry>(this.exec, [...this.ops, op], this.bindings, this.owner)
	}
	private cloneAs<Output>(ops: PipelineOp[]): MongoQueryable<Output> {
		return new MongoQueryable<Output>(this.exec, ops, this.bindings, this.owner)
	}
	bind(values: Record<string, BindValue>): Queryable<Entry> {
		const next = toBindings(values as Record<string, unknown>)
		return new MongoQueryable<Entry>(
			this.exec,
			[...this.ops],
			mergeBindings(this.bindings, next),
			this.owner
		)
	}
	protected freeze<T extends (row: never) => unknown>(run: T): T {
		if (Object.keys(this.bindings).length === 0) return run
		return freezeLambda(run as (...args: never[]) => unknown, this.bindings) as T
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
		try {
			const parsed = parseObject(selector as (e: Entry) => Record<string, unknown>, this.bindings)
			return this.cloneAs<Output>([...this.ops, { kind: 'select', parsed }])
		} catch {
			const parsed = parseScalarLambda(selector, this.bindings)
			return this.cloneAs<Output>([...this.ops, { kind: 'selectScalar', parsed }])
		}
	}
	orderBy(selector: (entry: Entry) => any): Queryable<Entry> {
		return this.cloneWith({
			kind: 'order',
			orders: [
				{
					selector: parseValue(selector as (e: Entry) => unknown, this.bindings),
					direction: 'asc',
				},
			],
		})
	}
	orderByDescending(selector: (entry: Entry) => any): Queryable<Entry> {
		return this.cloneWith({
			kind: 'order',
			orders: [
				{
					selector: parseValue(selector as (e: Entry) => unknown, this.bindings),
					direction: 'desc',
				},
			],
		})
	}
	thenBy(selector: (entry: Entry) => any): Queryable<Entry> {
		const last = this.ops[this.ops.length - 1]
		const parsed = parseValue(selector as (e: Entry) => unknown, this.bindings)
		if (last?.kind === 'order') {
			return new MongoQueryable<Entry>(
				this.exec,
				[
					...this.ops.slice(0, -1),
					{
						kind: 'order',
						orders: [...last.orders, { selector: parsed, direction: 'asc' as const }],
					},
				],
				this.bindings,
				this.owner
			)
		}
		return this.cloneWith({ kind: 'order', orders: [{ selector: parsed, direction: 'asc' }] })
	}
	thenByDescending(selector: (entry: Entry) => any): Queryable<Entry> {
		const last = this.ops[this.ops.length - 1]
		const parsed = parseValue(selector as (e: Entry) => unknown, this.bindings)
		if (last?.kind === 'order') {
			return new MongoQueryable<Entry>(
				this.exec,
				[
					...this.ops.slice(0, -1),
					{
						kind: 'order',
						orders: [...last.orders, { selector: parsed, direction: 'desc' as const }],
					},
				],
				this.bindings,
				this.owner
			)
		}
		return this.cloneWith({ kind: 'order', orders: [{ selector: parsed, direction: 'desc' }] })
	}
	skip(n: number): Queryable<Entry> {
		validateIndexArg('skip', n)
		return this.cloneWith({ kind: 'skip', n })
	}
	take(n: number): Queryable<Entry> {
		validateIndexArg('take', n)
		const prev = [...this.ops].reverse().find((o) => o.kind === 'take') as { n: number } | undefined
		return this.cloneWith({ kind: 'take', n: prev ? Math.min(prev.n, n) : n })
	}
	distinct(): Queryable<Entry> {
		throw new Error(
			'distinct() is not supported on MongoDB: project the key and group it, or materialize with toArray() first'
		)
	}
	reverse(): Queryable<Entry> {
		if (!this.ops.some((o) => o.kind === 'order')) {
			throw new Error(
				'reverse() without ordering is not supported on MongoDB: add orderBy() first or materialize with toArray() first'
			)
		}
		// Reverse the last order chain (documented: only the trailing order).
		const idx = this.ops.map((o) => o.kind).lastIndexOf('order')
		const target = this.ops[idx] as Extract<PipelineOp, { kind: 'order' }>
		const flipped = target.orders.map((o) => ({
			...o,
			direction: (o.direction === 'asc' ? 'desc' : 'asc') as 'asc' | 'desc',
		}))
		const ops = [
			...this.ops.slice(0, idx),
			{ kind: 'order', orders: flipped } as PipelineOp,
			...this.ops.slice(idx + 1),
		]
		return this.cloneAs<Entry>(ops)
	}
	join<Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner> | string,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, inner: Inner | null) => Result,
		modeOrOptions?: import('@linq.ts/core/provide').JoinMode
	): Queryable<Result> {
		assertReadableQueryable(inner, 'join')
		if (typeof inner === 'string') {
			throw new Error(
				'MongoDB join by collection name is not supported: pass a MongoDB queryable from the same database.'
			)
		}
		const { mode, request } = normalizeJoinMode(modeOrOptions)
		if (isMongoQueryable<Inner>(inner)) {
			if ((inner as MongoQueryable<Inner>).exec.dbIdentity !== this.exec.dbIdentity) {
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
			void request
			const parsedOuter = parseValue(outerKey as (e: Entry) => unknown, 'outer', this.bindings)
			const parsedInner = parseValue(
				innerKey as unknown as (e: Inner) => unknown,
				'inner',
				(inner as MongoQueryable<Inner>).bindingsOf()
			)
			let parsedResult: DbObject<Result>
			try {
				parsedResult = parseJoinResult(
					result as (o: Entry, i: Inner | null) => Result,
					this.bindings
				)
			} catch (e) {
				throw new Error(
					`Unsupported MongoDB join projection: ${(e as Error).message}. Project flat outer/inner columns.`
				)
			}
			for (const [, value] of Object.entries(parsedResult.properties)) {
				if (value instanceof DbObject) {
					throw new Error('Unsupported MongoDB join projection: project flat outer/inner columns.')
				}
			}
			return this.cloneAs<Result>([
				...this.ops,
				{
					kind: 'join',
					inner: () => inner,
					outerKey: parsedOuter,
					innerKey: parsedInner,
					result: parsedResult as unknown as DbObject<unknown>,
					mode,
				},
			])
		}
		if (isAsyncQueryable<Inner>(inner) || Symbol.iterator in Object(inner)) {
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
		throw new Error(
			'MongoDB join() of in-memory rows is not supported: pass a MongoDB queryable from the same database.'
		)
	}
	groupJoin<Inner, Key, Result>(
		_inner: Queryable<Inner> | IterableRoot<Inner>,
		_outerKey: (entry: Entry) => Key,
		_innerKey: (inner: Inner) => Key,
		_result: (outer: Entry, group: SyncQueryable<Inner>) => Result
	): Queryable<Result> {
		assertReadableQueryable(_inner, 'groupJoin')
		throw new Error(
			'groupJoin() is not supported on MongoDB: use join() or materialize with toArray() first'
		)
	}
	groupBy<Key extends LxValue, Result>(
		keySelector: (entry: Entry) => Key,
		resultSelector: (key: Key, entries: SyncQueryable<Entry>) => Result,
		having?: (key: Key, entries: SyncQueryable<Entry>) => boolean
	): Queryable<Result> {
		const key = parseValue(keySelector as (e: Entry) => unknown, this.bindings)
		let result: DbObject<Result>
		try {
			result = parseGroupResult<Entry, Key, Result>(resultSelector, this.bindings)
		} catch (e) {
			throw new Error(`Unsupported MongoDB groupBy projection: ${(e as Error).message}`)
		}
		let havingParsed: DbValue | undefined
		if (having) {
			try {
				havingParsed = parseGroupPredicate(having, this.bindings)
			} catch (e) {
				throw new Error(`Unsupported MongoDB HAVING: ${(e as Error).message}`)
			}
		}
		return this.cloneAs<Result>([
			...this.ops,
			{
				kind: 'groupBy',
				key,
				result: result as unknown as DbObject<unknown>,
				having: havingParsed,
			},
		])
	}
	append(_entry: Entry): Queryable<Entry> {
		return unsupportedSequence('append', 'MongoDB')
	}
	prepend(_entry: Entry): Queryable<Entry> {
		return unsupportedSequence('prepend', 'MongoDB')
	}
	skipWhile(_predicate: Predicate<Entry>): Queryable<Entry> {
		return unsupportedSequence('skipWhile', 'MongoDB')
	}
	takeWhile(_predicate: Predicate<Entry>): Queryable<Entry> {
		return unsupportedSequence('takeWhile', 'MongoDB')
	}
	skipLast(_n: number): Queryable<Entry> {
		return unsupportedSequence('skipLast', 'MongoDB')
	}
	takeLast(_n: number): Queryable<Entry> {
		return unsupportedSequence('takeLast', 'MongoDB')
	}
	chunk(_size: number): Queryable<Entry[]> {
		return unsupportedSequence('chunk', 'MongoDB')
	}
	zip<Other, Result>(
		_other: SyncQueryable<Other> | IterableRoot<Other>,
		_selector: (a: Entry, b: Other) => Result
	): Queryable<Result> {
		return unsupportedSequence('zip', 'MongoDB')
	}
	selectMany<Output>(
		_selector: (entry: Entry) => SyncQueryable<Output> | Output[] | Iterable<Output>
	): Queryable<Output> {
		throw new Error(
			'selectMany() is not supported on MongoDB: there is no nested collection per row \u2014 use join or materialize with toArray() first'
		)
	}
	aggregateBy<Key, Acc>(
		_k: (entry: Entry) => Key,
		_s: Acc,
		_f: (acc: Acc, entry: Entry) => Acc
	): Queryable<{ key: Key; value: Acc }> {
		throw new Error(
			'aggregateBy() with an arbitrary fold is not supported on MongoDB: use groupBy() plus sum/count/avg/min/max, or materialize with toArray() first'
		)
	}
	defaultIfEmpty(_dft?: Entry): Queryable<Entry> {
		throw new Error(
			'defaultIfEmpty() is not supported on MongoDB: materialize with toArray() first'
		)
	}
	order(): Queryable<Entry> {
		throw new Error(
			'order() without a scalar selection is not supported on MongoDB: select a scalar first, or materialize with toArray() first'
		)
	}
	orderDescending(): Queryable<Entry> {
		throw new Error(
			'orderDescending() without a scalar selection is not supported on MongoDB: select a scalar first, or materialize with toArray() first'
		)
	}
	countBy<Key>(keySelector: (entry: Entry) => Key): Queryable<{ key: Key; count: number }> {
		return this.groupBy(keySelector as (e: Entry) => LxValue, (key, g) => ({
			key: key as unknown as Key,
			count: g.count(),
		})) as unknown as Queryable<{ key: Key; count: number }>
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
	cast<Output>(fn: (entry: Entry) => Output): Queryable<Output> {
		const run = async (): Promise<Output[]> => {
			const rows = await this.toArray()
			return rows.map((r) => (fn as (x: Entry) => Output)(r))
		}
		return MongoClientRows.fromRows(this.exec, run, this.owner)
	}
	ofType<Output extends Entry>(guard: (entry: Entry) => entry is Output): Queryable<Output> {
		try {
			return this.where(guard as unknown as (e: Entry) => boolean) as unknown as Queryable<Output>
		} catch (e) {
			throw new Error(
				`ofType() guard is not translatable on MongoDB: ${(e as Error).message}. Materialize with toArray() first`
			)
		}
	}
	concat(_other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		throw new Error('concat() is not supported on MongoDB: materialize with toArray() first')
	}
	union(_other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		throw new Error('union() is not supported on MongoDB: materialize with toArray() first')
	}
	unionBy<Key>(
		_other: Queryable<Entry> | IterableRoot<Entry>,
		_keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		throw new Error('unionBy() is not supported on MongoDB: materialize with toArray() first')
	}
	intersect(_other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		throw new Error('intersect() is not supported on MongoDB: materialize with toArray() first')
	}
	intersectBy<Key>(
		_other: Queryable<Entry> | IterableRoot<Entry>,
		_keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		throw new Error('intersectBy() is not supported on MongoDB: materialize with toArray() first')
	}
	except(_other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		throw new Error('except() is not supported on MongoDB: materialize with toArray() first')
	}
	exceptBy<Key>(
		_other: Queryable<Entry> | IterableRoot<Entry>,
		_keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		throw new Error('exceptBy() is not supported on MongoDB: materialize with toArray() first')
	}
	distinctBy<Key>(_keySelector: (entry: Entry) => Key): Queryable<Entry> {
		throw new Error(
			'distinctBy() is not supported on MongoDB: use groupBy() plus an aggregate, or materialize with toArray() first'
		)
	}
	sequenceEqual(_other: Queryable<Entry> | IterableRoot<Entry>): Promise<boolean> {
		throw new Error('sequenceEqual() is not supported on MongoDB: materialize with toArray() first')
	}
	contains(_value: Entry): Promise<boolean> {
		throw new Error(
			'contains() is not supported on MongoDB: use any() with an equality predicate, or materialize with toArray() first'
		)
	}
	/** Deferred plan inspection: collection + stages, no commands executed. */
	toPipeline(): { collection: string; stages: Record<string, unknown>[] } {
		const compiled = compilePipeline({
			collection: this.exec.collection,
			schema: this.exec.schema,
			ops: this.ops,
		})
		return {
			collection: this.exec.collection,
			stages: cloneBson(compiled.stages) as Record<string, unknown>[],
		}
	}
	/** BSON-preserving clone of the inspection plan (never the live pipeline). */
	toQueryPlan(): { collection: string; stages: Record<string, unknown>[] }[] {
		return [this.toPipeline()]
	}
	bindingsOf(): Bindings {
		return { ...this.bindings }
	}
	private compileForExec(extra?: PipelineOp[]): ReturnType<typeof compilePipeline> {
		return compilePipeline({
			collection: this.exec.collection,
			schema: this.exec.schema,
			ops: extra ? [...this.ops, ...extra] : [...this.ops],
		})
	}
	private coll(): MongoCollectionLike {
		return this.exec.db.collection(this.exec.collection)
	}
	private async runPipeline(
		compiled: ReturnType<typeof compilePipeline>,
		signal?: AbortSignal
	): Promise<Record<string, unknown>[]> {
		const cursor = this.coll().aggregate(
			cloneBson(compiled.stages) as Document[],
			signal ? { signal } : undefined
		)
		const out: Record<string, unknown>[] = []
		try {
			for await (const doc of cursor) out.push(doc as Record<string, unknown>)
			return out
		} catch (e) {
			throw wrapGuardError(e, this.exec.collection, compiled.participating)
		} finally {
			try {
				await cursor.close()
			} catch {
				/* already closed */
			}
		}
	}
	private decodeRows(
		docs: Record<string, unknown>[],
		compiled: ReturnType<typeof compilePipeline>
	): Entry[] {
		if (compiled.decoders.length === 0) {
			return docs.map(
				(d) =>
					applyCodecs(
						stripGenerated(d),
						this.exec.codecs,
						this.exec.schema,
						this.exec.collection
					) as unknown as Entry
			)
		}
		let rows: unknown[] = docs
		for (const decode of compiled.decoders) {
			const next: unknown[] = []
			for (const row of rows) {
				const decoded = (decode as (d: Record<string, unknown>) => unknown)(
					row as Record<string, unknown>
				)
				if (Array.isArray(decoded) && (decode as { __join?: boolean }).__join === true)
					next.push(...(decoded as unknown[]))
				else next.push(decoded)
			}
			rows = next
		}
		return rows as Entry[]
	}
	async toArray(): Promise<Entry[]> {
		const compiled = this.compileForExec()
		const docs = await this.runPipeline(compiled)
		return this.decodeRows(docs, compiled)
	}
	async *[Symbol.asyncIterator](): AsyncGenerator<Entry, void, void> {
		const compiled = this.compileForExec()
		const cursor = this.coll().aggregate(cloneBson(compiled.stages) as Document[], undefined)
		try {
			for await (const doc of cursor) {
				let rows: unknown[] = [stripGenerated(doc as Record<string, unknown>)]
				for (const decode of compiled.decoders) {
					const next: unknown[] = []
					for (const row of rows) {
						const decoded = (decode as (d: Record<string, unknown>) => unknown)(
							row as Record<string, unknown>
						)
						if (Array.isArray(decoded) && (decode as { __join?: boolean }).__join === true)
							next.push(...(decoded as unknown[]))
						else next.push(decoded)
					}
					rows = next
				}
				for (const r of rows) yield r as Entry
			}
		} catch (e) {
			throw wrapGuardError(e, this.exec.collection, compiled.participating)
		} finally {
			try {
				await cursor.close()
			} catch {
				/* closed */
			}
		}
	}
	private filtered(
		predicate: Predicate<Entry> | null | undefined,
		op: string
	): MongoQueryable<Entry> {
		const filter = normalizeOptionalPredicate(predicate, op)
		if (!filter) return this
		const parsed =
			typeof predicate === 'function'
				? parsePredicate(predicate as (e: Entry) => boolean, this.bindings)
				: partialToDbValue(predicate as Partial<Entry>)
		return this.cloneWith({ kind: 'where', parsed })
	}
	async first(predicate?: Predicate<Entry>): Promise<Entry> {
		const q = this.filtered(predicate, 'first')
		const rows = await q.cloneWith({ kind: 'take', n: 1 }).toArray()
		if (rows.length === 0) throwEmpty('first')
		return rows[0]
	}
	firstOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Promise<Entry | null> {
		return firstOrDefaultImpl(this, predicate, dft)
	}
	async single(predicate?: Predicate<Entry>): Promise<Entry> {
		const q = this.filtered(predicate, 'single')
		const rows = await q.cloneWith({ kind: 'take', n: 2 }).toArray()
		if (rows.length === 0) throwEmpty('single')
		if (rows.length > 1) throwMoreThanOne('single')
		return rows[0]
	}
	singleOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Promise<Entry | null> {
		return singleOrDefaultImpl(this, predicate, dft)
	}
	async last(predicate?: Predicate<Entry>): Promise<Entry> {
		const q = this.filtered(predicate, 'last')
		const rows = await q.toArray()
		if (rows.length === 0) throwEmpty('last')
		return rows[rows.length - 1]
	}
	lastOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Promise<Entry | null> {
		return lastOrDefaultImpl(this, predicate, dft)
	}
	async elementAt(index: number): Promise<Entry> {
		validateIndexArg('elementAt', index)
		const rows = await this.cloneWith({ kind: 'take', n: index + 1 }).toArray()
		if (index >= rows.length) throwOutOfRange(index)
		return rows[index]
	}
	elementAtOrDefault(index: number, dft?: Entry | null): Promise<Entry | null> {
		return elementAtOrDefaultImpl(this, index, dft)
	}
	async any(predicate?: Predicate<Entry>): Promise<boolean> {
		const q = this.filtered(predicate, 'any')
		return (await q.cloneWith({ kind: 'take', n: 1 }).toArray()).length > 0
	}
	async all(predicate: Predicate<Entry>): Promise<boolean> {
		requirePredicate(predicate, 'all')
		const parsed =
			typeof predicate === 'function'
				? parsePredicate(predicate as (e: Entry) => boolean, this.bindings)
				: partialToDbValue(predicate as Partial<Entry>)
		// Bounded counterexample probe: one row violating the predicate.
		const negated = negateForProbe(parsed)
		const compiled = compilePipeline({
			collection: this.exec.collection,
			schema: this.exec.schema,
			ops: [...this.ops, { kind: 'where', parsed: negated }, { kind: 'take', n: 1 }],
		})
		return (await this.runPipeline(compiled)).length === 0
	}
	async count(predicate?: Predicate<Entry>): Promise<number> {
		const q = this.filtered(predicate, 'count')
		const compiled = compilePipeline({
			collection: q.exec.collection,
			schema: q.exec.schema,
			ops: [
				...q.ops,
				{ kind: 'groupBy', key: countKey(), result: countResult(), having: undefined },
			],
		})
		const docs = await q.runPipeline(compiled)
		if (docs.length === 0) return 0
		return decodeTerminal((docs[0] as Record<string, unknown>).count, 'count')
	}
	longCount(predicate?: Predicate<Entry>): Promise<number> {
		return this.count(predicate)
	}
	async sum(): Promise<number>
	async sum(s: (entry: Entry) => number): Promise<number>
	async sum(s?: (entry: Entry) => number): Promise<number> {
		return this.numericTerminal('sum', s)
	}
	async avg(): Promise<number>
	async avg(s: (entry: Entry) => number): Promise<number>
	async avg(s?: (entry: Entry) => number): Promise<number> {
		return this.numericTerminal('avg', s)
	}
	async average(): Promise<number>
	async average(s: (entry: Entry) => number): Promise<number>
	async average(s?: (entry: Entry) => number): Promise<number> {
		return this.numericTerminal('avg', s as (entry: Entry) => number)
	}
	async min(): Promise<number>
	async min(s: (entry: Entry) => number): Promise<number>
	async min(s?: (entry: Entry) => number): Promise<number> {
		return this.numericTerminal('min', s)
	}
	async max(): Promise<number>
	async max(s: (entry: Entry) => number): Promise<number>
	async max(s?: (entry: Entry) => number): Promise<number> {
		return this.numericTerminal('max', s)
	}
	private async numericTerminal(
		fn: 'sum' | 'avg' | 'min' | 'max',
		selector?: (entry: Entry) => number
	): Promise<number> {
		if (!selector) {
			throw new Error(
				`parameterless ${fn}() over a document row is not supported on MongoDB: pass a selector (e.g. .${fn}((u) => u.age)), or materialize scalars with toArray() first`
			)
		}
		const parsed = parseScalarLambda(selector as (e: Entry) => number, this.bindings)
		const compiled = compilePipeline({
			collection: this.exec.collection,
			schema: this.exec.schema,
			ops: [
				...this.ops,
				{ kind: 'groupBy', key: countKey(), result: numericResult(fn, parsed), having: undefined },
			],
		})
		const docs = await this.runPipeline(compiled)
		if (docs.length === 0) {
			if (fn === 'sum') return 0
			throwEmpty(fn)
		}
		return decodeTerminal((docs[0] as Record<string, unknown>).value, fn)
	}
	async minBy(keySelector: (entry: Entry) => any): Promise<Entry | null> {
		const parsed = parseValue(keySelector as (e: Entry) => unknown, this.bindings)
		if (!(parsed instanceof DbVariable) || parsed.name.startsWith('__')) {
			throw new Error(
				'MongoDB minBy() supports declared scalar field keys: computed expressions need a select() first.'
			)
		}
		const q = new MongoQueryable<Entry>(
			this.exec,
			[
				...this.ops,
				{ kind: 'order', orders: [{ selector: parsed, direction: 'asc' }] },
				{ kind: 'take', n: 1 },
			],
			this.bindings,
			this.owner
		)
		const rows = await q.toArray()
		return (rows[0] ?? null) as Entry | null
	}
	async maxBy(keySelector: (entry: Entry) => any): Promise<Entry | null> {
		const parsed = parseValue(keySelector as (e: Entry) => unknown, this.bindings)
		if (!(parsed instanceof DbVariable) || parsed.name.startsWith('__')) {
			throw new Error(
				'MongoDB maxBy() supports declared scalar field keys: computed expressions need a select() first.'
			)
		}
		const q = new MongoQueryable<Entry>(
			this.exec,
			[
				...this.ops,
				{ kind: 'order', orders: [{ selector: parsed, direction: 'desc' }] },
				{ kind: 'take', n: 1 },
			],
			this.bindings,
			this.owner
		)
		const rows = await q.toArray()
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
function requirePredicate(predicate: unknown, op: string): void {
	if (typeof predicate !== 'function' && (predicate === null || typeof predicate !== 'object')) {
		throw new Error(`${op} predicate must be a function or a partial object`)
	}
}
function negateForProbe(parsed: DbValue): DbValue {
	// Reuse the lowering negation shape: NOT(expr). Partial snapshots lower
	// to conjunctions already, so a single NOT probe is the counterexample.
	return new DbOperator('!', parsed)
}
function countKey(): DbValue {
	return new DbAtom(1)
}
function countResult(): DbObject<unknown> {
	return new DbObject({ count: new DbOperator('__count') })
}
function numericResult(fn: 'sum' | 'avg' | 'min' | 'max', parsed: DbValue): DbObject<unknown> {
	const ops: Record<string, string> = { sum: '__sum', avg: '__avg', min: '__min', max: '__max' }
	return new DbObject({ value: new DbOperator(ops[fn], parsed) })
}
/** Drop server-generated fields (normalization/guard/projection internals). */
function stripGenerated(doc: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {}
	for (const [k, v] of Object.entries(doc)) {
		if (k === '__joined') continue
		if (
			k.startsWith('__n_') ||
			k.startsWith('__g_') ||
			k.startsWith('__p_') ||
			k.startsWith('__v_')
		) {
			continue
		}
		out[k] = v
	}
	return out
}
function cloneBson<T>(value: T): T {
	const sc = (globalThis as { structuredClone?: <V>(v: V) => V }).structuredClone
	if (typeof sc === 'function') {
		try {
			return sc(value)
		} catch {
			/* fall through */
		}
	}
	return JSON.parse(JSON.stringify(value)) as T
}
/** Client-side rows behind the Queryable shape (explicit local fallback). */
class MongoClientRows<T> implements Queryable<T> {
	readonly owner: object
	private cache: T[] | null = null
	private constructor(
		private readonly fn: () => Promise<T[]>,
		owner: object
	) {
		this.owner = owner
	}
	static fromRows<T>(
		_exec: MongoExecCtx,
		fn: () => Promise<T[]>,
		owner: object
	): MongoClientRows<T> {
		return new MongoClientRows<T>(fn, owner)
	}
	private async rows(): Promise<T[]> {
		if (this.cache === null) this.cache = await this.fn()
		return this.cache
	}
	/** Forward one sequence op through the async memory adapter over fetched rows. */
	private viaMem<R>(apply: (q: Queryable<T>) => Queryable<R>): Queryable<R> {
		return MongoClientRows.fromRows(
			undefined as unknown as MongoExecCtx,
			async () =>
				apply(
					MemQueryable.from(await this.rows(), this.owner) as Queryable<T>
				).toArray() as Promise<R[]>,
			this.owner
		) as unknown as Queryable<R>
	}
	bind(_values: Record<string, BindValue>): Queryable<T> {
		throw new Error(
			'bind() after a client-side op is not supported on MongoDB: bind before materializing with toArray() first'
		)
	}
	where(_p: Predicate<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	select<O>(_s: (entry: T) => O): Queryable<O> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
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
		if (r.length === 0) throwEmpty('first')
		return r[0]
	}
	firstOrDefault(p?: Predicate<T> | null, d?: T | null): Promise<T | null> {
		return firstOrDefaultImpl(this, p, d)
	}
	async single(_p?: Predicate<T>): Promise<T> {
		const r = await this.rows()
		if (r.length === 0) throwEmpty('single')
		if (r.length > 1) throwMoreThanOne('single')
		return r[0]
	}
	singleOrDefault(p?: Predicate<T> | null, d?: T | null): Promise<T | null> {
		return singleOrDefaultImpl(this, p, d)
	}
	async last(_p?: Predicate<T>): Promise<T> {
		const r = await this.rows()
		if (r.length === 0) throwEmpty('last')
		return r[r.length - 1]
	}
	lastOrDefault(p?: Predicate<T> | null, d?: T | null): Promise<T | null> {
		return lastOrDefaultImpl(this, p, d)
	}
	async elementAt(i: number): Promise<T> {
		const r = await this.rows()
		if (i < 0 || i >= r.length) throwOutOfRange(i)
		return r[i]
	}
	elementAtOrDefault(index: number, dft?: T | null): Promise<T | null> {
		return elementAtOrDefaultImpl(this, index, dft)
	}
	async any(_p?: Predicate<T>): Promise<boolean> {
		return (await this.rows()).length > 0
	}
	async all(_p: Predicate<T>): Promise<boolean> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	async contains(_v: T): Promise<boolean> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	async sequenceEqual(_o: Queryable<T> | IterableRoot<T>): Promise<boolean> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	unionBy<Key>(_o: Queryable<T> | IterableRoot<T>, _k: (e: T) => Key): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	intersect(_o: Queryable<T> | IterableRoot<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	intersectBy<Key>(_o: Queryable<T> | IterableRoot<T>, _k: (e: T) => Key): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	except(_o: Queryable<T> | IterableRoot<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	exceptBy<Key>(_o: Queryable<T> | IterableRoot<T>, _k: (e: T) => Key): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	distinctBy<Key>(_k: (e: T) => Key): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	concat(_o: Queryable<T> | IterableRoot<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	union(_o: Queryable<T> | IterableRoot<T>): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	groupJoin<Inner, Key, Result>(
		_i: Queryable<Inner> | IterableRoot<Inner>,
		_ok: (e: T) => Key,
		_ik: (x: Inner) => Key,
		_r: (o: T, g: SyncQueryable<Inner>) => Result
	): Queryable<Result> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	orderBy(_s: (entry: T) => unknown): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	orderByDescending(_s: (entry: T) => unknown): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	thenBy(_s: (entry: T) => unknown): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	thenByDescending(_s: (entry: T) => unknown): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	skip(_n: number): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	take(_n: number): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	distinct(): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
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
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	groupBy<Key extends LxValue, Result>(
		_k: (e: T) => Key,
		_r: (key: Key, es: SyncQueryable<T>) => Result
	): Queryable<Result> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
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
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	defaultIfEmpty(..._d: [T?]): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	order(): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	orderDescending(): Queryable<T> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	countBy<Key>(_k: (e: T) => Key): Queryable<{ key: Key; count: number }> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	async toDictionary<Key, Element = T>(
		_k: (e: T) => Key,
		_e?: (x: T) => Element
	): Promise<Map<Key, Element>> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	async toLookup<Key, Element = T>(
		_k: (e: T) => Key,
		_e?: (x: T) => Element
	): Promise<Map<Key, Element[]>> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	async toHashSet(): Promise<Set<T>> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	async toList(): Promise<T[]> {
		return this.rows()
	}
	cast<O>(_fn: (e: T) => O): Queryable<O> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	ofType<O extends T>(_g: (e: T) => e is O): Queryable<O> {
		throw new Error(
			'chained ops after a client-side op are not supported on MongoDB: materialize with toArray() first'
		)
	}
	async count(_p?: Predicate<T>): Promise<number> {
		return (await this.rows()).length
	}
	async longCount(_p?: Predicate<T>): Promise<number> {
		return (await this.rows()).length
	}
	async sum(_s?: (e: T) => number): Promise<number> {
		const r = await this.rows()
		return (r as unknown as number[]).reduce(
			(a, x) =>
				a +
				(typeof _s === 'function'
					? (_s as (e: T) => number)(x as unknown as T)
					: (x as unknown as number)),
			0
		)
	}
	async avg(_s?: (e: T) => number): Promise<number> {
		const r = await this.rows()
		if (r.length === 0) throwEmpty('avg')
		const t = r.reduce(
			(a, x) =>
				a +
				(typeof _s === 'function'
					? (_s as (e: T) => number)(x as unknown as T)
					: (x as unknown as number)),
			0
		)
		return t / r.length
	}
	async average(_s?: (e: T) => number): Promise<number> {
		return this.avg(_s)
	}
	async min(_s?: (e: T) => number): Promise<number> {
		const r = await this.rows()
		const vs = typeof _s === 'function' ? r.map(_s) : (r as unknown as number[])
		if (vs.length === 0) throwEmpty('min')
		return Math.min(...vs)
	}
	async max(_s?: (e: T) => number): Promise<number> {
		const r = await this.rows()
		const vs = typeof _s === 'function' ? r.map(_s) : (r as unknown as number[])
		if (vs.length === 0) throwEmpty('max')
		return Math.max(...vs)
	}
	async minBy<Key>(_k: (e: T) => Key): Promise<T | null> {
		throw new Error(
			'minBy is not supported after a client-side op: materialize with toArray() first'
		)
	}
	async maxBy<Key>(_k: (e: T) => Key): Promise<T | null> {
		throw new Error(
			'maxBy is not supported after a client-side op: materialize with toArray() first'
		)
	}
	async aggregate<Acc>(
		_s: Acc,
		_f: (a: Acc, e: T) => Acc,
		_r?: (a: Acc) => unknown
	): Promise<unknown> {
		let acc = _s
		for (const row of await this.rows()) acc = _f(acc, row)
		return _r ? _r(acc) : acc
	}
}
void DirectQueryable
