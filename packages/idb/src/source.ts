import {
	assertReadableQueryable,
	buildDictionary,
	buildHashSet,
	buildLookup,
	compareBy,
	type DbValue,
	DirectQueryable,
	elementAtOrDefaultImpl,
	firstOrDefaultImpl,
	type IterableRoot,
	type JoinKind,
	type LxValue,
	lastOrDefaultImpl,
	MemQueryable,
	normalizeOptionalPredicate,
	normalizeRequiredPredicate,
	type Predicate,
	parseObject,
	parsePredicate,
	parseScalarLambda,
	partialToDbValue,
	type Queryable,
	type SyncQueryable,
	singleOrDefaultImpl,
	stableKey,
	throwEmpty,
	throwMoreThanOne,
	throwOutOfRange,
	validateIndexArg,
} from '@linq.ts/core/provide'
import { evalDbValue, evalPredicate } from './eval'
import {
	closeDatabase,
	type IdbCursorRequest,
	type IdbIndex,
	type IdbObjectStore,
	idbFactory,
	openDatabase,
} from './idb'
import { buildIDBKeyRange, countLeaves, describePlan, extractKeyRange } from './keyrange'
import { type IdbOp, isShapeOp, materializeOther } from './ops'
import type { IndexedDbConfig, IndexedDbDiagnostics, IndexedDbStoreDecl } from './types'

export class IndexedDbQueryable<Entry> implements Queryable<Entry> {
	readonly owner: object
	constructor(
		private readonly config: IndexedDbConfig,
		private readonly storeName: string,
		private readonly ops: IdbOp[] = [],
		owner?: object,
		private readonly diagnostics?: IndexedDbDiagnostics
	) {
		this.owner = owner ?? {}
	}
	get __diagnostics(): IndexedDbDiagnostics | undefined {
		return this.diagnostics
	}
	get __store(): string {
		return this.storeName
	}
	get __decl(): IndexedDbStoreDecl {
		const decl = this.config.stores[this.storeName]
		if (!decl)
			throw new Error(
				`IndexedDB store '${this.storeName}' is not declared in the provider schema (db '${this.config.dbName}'). Declare it under \`stores: { ${this.storeName}: { ... } }\`.`
			)
		return decl
	}
	private cloneWith(op: IdbOp): IndexedDbQueryable<Entry> {
		return new IndexedDbQueryable<Entry>(
			this.config,
			this.storeName,
			[...this.ops, op],
			this.owner,
			this.diagnostics
		)
	}
	private cloneAs<Output>(ops: IdbOp[]): IndexedDbQueryable<Output> {
		return new IndexedDbQueryable<Output>(
			this.config,
			this.storeName,
			ops,
			this.owner,
			this.diagnostics
		)
	}
	where(predicate: Predicate<Entry>): Queryable<Entry> {
		if (typeof predicate === 'function') {
			const parsed = parsePredicate(predicate)
			return this.cloneWith({
				kind: 'where',
				run: predicate as (row: never) => boolean,
				parsed,
			})
		}
		if (predicate !== null && typeof predicate === 'object') {
			const parsed = partialToDbValue(predicate as Partial<Entry>)
			const filter = normalizeRequiredPredicate(predicate, 'where')
			return this.cloneWith({
				kind: 'where',
				run: filter as (row: never) => boolean,
				parsed,
			})
		}
		throw new Error('where predicate must be a function or a partial object')
	}
	select<Output>(selector: (entry: Entry) => Output): Queryable<Output> {
		try {
			const parsed = parseObject(selector as (entry: Entry) => Record<string, unknown>)
			const run = (row: never): unknown => evalDbValue(parsed as never, row)
			return this.cloneAs<Output>([...this.ops, { kind: 'select', run }])
		} catch {
			const parsed = parseScalarLambda(selector)
			const run = (row: never): unknown => evalDbValue(parsed, row)
			return this.cloneAs<Output>([...this.ops, { kind: 'selectScalar', run }])
		}
	}
	private keyPathField(): string | null {
		const kp = this.__decl.keyPath
		return typeof kp === 'string' ? kp : null
	}
	private indexFields(): Map<string, string> {
		const out = new Map<string, string>()
		for (const idx of this.__decl.indexes ?? [])
			if (typeof idx.keyPath === 'string') out.set(idx.name, idx.keyPath)
		return out
	}
	private leadingWheres(): { run: (row: never) => boolean; parsed: DbValue }[] {
		// Only wheres composed before the first shape-changing op address store
		// rows: they drive key-range extraction and residual filtering. Wheres
		// after a shape change (select/join/groupBy/…) address the new shape
		// and are replayed in the sync pipeline instead (see executePipeline).
		const out: { run: (row: never) => boolean; parsed: DbValue }[] = []
		for (const o of this.ops) {
			if (o.kind === 'where') {
				out.push(o as { run: (row: never) => boolean; parsed: DbValue })
				continue
			}
			if (isShapeOp(o)) break
		}
		return out
	}
	private async collectCandidates(): Promise<unknown[]> {
		const decl = this.__decl
		const whereParsed = this.leadingWheres().map((w) => w.parsed)
		void decl
		return this.collectWithParsed(whereParsed as import('@linq.ts/core/provide').DbValue[])
	}
	private async collectWithParsed(
		whereParsed: import('@linq.ts/core/provide').DbValue[]
	): Promise<unknown[]> {
		// validates declared
		void this.__decl
		const keyPath = this.keyPathField()
		const plan = extractKeyRange(whereParsed, keyPath, this.indexFields())
		const dir = this.diagnostics
		const openDb = await openDatabase(this.config)
		try {
			if (!openDb.objectStoreNames.contains(this.storeName)) {
				throw new Error(
					`IndexedDB store '${this.storeName}' does not exist in database '${this.config.dbName}'. Declare it under \`stores: { ${this.storeName}: { ... } }\` and bump \`version\` so \`onupgradeneeded\` creates it.`
				)
			}
			let cursorLimit: number | null = null
			// The cursor limit is an optimization only: executePipeline replays
			// every op (skip/take/order/where/...) over the collected rows, so the
			// limit must never discard rows the query could return. Stopping the
			// cursor early is valid only when the cursor yields exactly the
			// query's rows: no residual where filtering (every where leaf
			// consumed by the key-range plan), no skip (take-after-skip needs
			// rows past the skip), and nothing after the take that reshapes rows.
			const whereCovered =
				plan !== null &&
				plan.remaining.length === 0 &&
				plan.consumed.length === countLeaves(whereParsed)
			for (const op of this.ops) {
				if (op.kind === 'where' || op.kind === 'select' || op.kind === 'selectScalar') {
					continue
				}
				if (op.kind === 'take') {
					cursorLimit = cursorLimit === null ? op.n : Math.min(cursorLimit, op.n)
					continue
				}
				cursorLimit = null
				break
			}
			if (!whereCovered) cursorLimit = null
			if (dir) dir.takeLimit = cursorLimit
			const range = plan ? buildIDBKeyRange(plan) : undefined
			const indexName = plan?.indexName ?? null
			if (dir)
				dir.openCalls.push({
					store: this.storeName,
					index: indexName,
					range: plan ? describePlan(plan) : null,
				})
			const tx = openDb.transaction(this.storeName, 'readonly')
			const store = tx.objectStore(this.storeName)
			if (indexName !== null && !store.indexNames.contains(indexName)) {
				throw new Error(
					`IndexedDB index '${indexName}' does not exist on store '${this.storeName}' (db '${this.config.dbName}'). Declare it under \`stores: { ${this.storeName}: { indexes: [...] } }\` and bump \`version\` so \`onupgradeneeded\` creates it.`
				)
			}
			const source: IdbObjectStore | IdbIndex = indexName !== null ? store.index(indexName) : store
			const pairs = await new Promise<{ key: unknown; value: unknown }[]>((resolve, reject) => {
				const out: { key: unknown; value: unknown }[] = []
				let req: IdbCursorRequest
				try {
					req = source.openCursor(range, 'next')
				} catch (e) {
					reject(e)
					return
				}
				req.onsuccess = (ev) => {
					const cursor = ev.target.result
					if (cursor === null) {
						if (dir) dir.scanned += out.length
						resolve(out)
						return
					}
					if (cursorLimit !== null && out.length >= cursorLimit) {
						if (dir) dir.scanned += out.length
						try {
							tx.abort()
						} catch {}
						resolve(out)
						return
					}
					out.push({ key: (cursor as { primaryKey?: unknown }).primaryKey, value: cursor.value })
					try {
						cursor.continue()
					} catch (e) {
						reject(e)
					}
				}
				req.onerror = (ev) => reject(ev.target.error ?? new Error('IndexedDB cursor failed'))
			})
			// Index cursors walk index order: restore primary-key order so index
			// and store cursors yield identical candidate sequences (deterministic
			// parity with the in-memory root order; explicit orderBy still sorts
			// client-side afterwards).
			if (indexName !== null) {
				const cmp = idbFactory().cmp.bind(idbFactory())
				pairs.sort((a, b) => cmp(a.key, b.key))
			}
			return pairs.map((p) => p.value)
		} finally {
			closeDatabase(openDb)
		}
	}
	async executePipeline(): Promise<unknown[]> {
		const candidates = await this.collectCandidates()
		const whereOps = this.leadingWheres() as {
			run: (row: never) => boolean
			parsed: import('@linq.ts/core/provide').DbValue
		}[]
		let rows: unknown[] = candidates
		if (whereOps.length > 0) {
			rows = rows.filter((row) =>
				whereOps.every((w) => {
					try {
						return evalPredicate(w.parsed, row)
					} catch {
						return (w.run as (row: unknown) => boolean)(row)
					}
				})
			)
		}
		let sync: SyncQueryable<unknown> = new DirectQueryable<unknown>(rows as Iterable<unknown>, [])
		// Wheres before the first shape change were already applied as the
		// residual above; wheres after a shape change (select/join/groupBy/…)
		// address the new shape and are applied here, in order, via their
		// closures (user function or snapshot matcher).
		const leading = new Set<unknown>(this.leadingWheres() as unknown[])
		for (const op of this.ops) {
			switch (op.kind) {
				case 'where':
					if (!(leading as Set<object>).has(op as object)) {
						sync = sync.where(
							op.run as unknown as (row: unknown) => boolean
						) as SyncQueryable<unknown>
					}
					break
				case 'select':
				case 'selectScalar':
				case 'cast':
					sync = sync.select(op.run as (row: unknown) => unknown)
					break
				case 'ofType':
					sync = sync.where(op.run as (row: unknown) => boolean) as SyncQueryable<unknown>
					break
				case 'order':
					sync = applyOrders(sync, op.orders)
					break
				case 'skip':
					sync = sync.skip(op.n)
					break
				case 'take':
					sync = sync.take(op.n)
					break
				case 'distinct':
					sync = sync.distinct()
					break
				case 'distinctBy':
					sync = sync.distinctBy(op.run as (row: unknown) => unknown)
					break
				case 'defaultIfEmpty':
					sync = sync.defaultIfEmpty(op.dft as never)
					break
				case 'reverse':
					sync = sync.reverse()
					break
				case 'concat': {
					const o = await op.rows()
					sync = sync.concat(o as IterableRoot<unknown>)
					break
				}
				case 'set': {
					const o = await op.rows()
					if (op.op === 'union') sync = sync.union(o as IterableRoot<unknown>)
					else if (op.op === 'unionAll') sync = sync.concat(o as IterableRoot<unknown>)
					else if (op.op === 'intersect') sync = sync.intersect(o as IterableRoot<unknown>)
					else sync = sync.except(o as IterableRoot<unknown>)
					break
				}
				case 'setBy': {
					const o = await op.rows()
					if (op.op === 'union')
						sync = sync.unionBy(o as IterableRoot<unknown>, op.key as (row: unknown) => never)
					else if (op.op === 'intersect')
						sync = sync.intersectBy(o as IterableRoot<unknown>, op.key as (row: unknown) => never)
					else sync = sync.exceptBy(o as IterableRoot<unknown>, op.key as (row: unknown) => never)
					break
				}
				case 'join': {
					const inner = await op.inner()
					sync = sync.join(
						inner as IterableRoot<unknown>,
						op.outerKey as (row: unknown) => never,
						op.innerKey as (row: unknown) => never,
						op.result as (o: unknown, i: unknown) => never,
						op.mode
					) as SyncQueryable<unknown>
					break
				}
				case 'groupJoin': {
					const inner = await op.inner()
					sync = sync.groupJoin(
						inner as IterableRoot<unknown>,
						op.outerKey as (row: unknown) => never,
						op.innerKey as (row: unknown) => never,
						op.result as (o: unknown, g: SyncQueryable<unknown>) => never
					) as SyncQueryable<unknown>
					break
				}
				case 'groupBy': {
					sync = (
						sync as unknown as {
							groupBy(
								k: (r: unknown) => unknown,
								r: (k: unknown, g: SyncQueryable<unknown>) => unknown
							): SyncQueryable<unknown>
						}
					).groupBy(
						op.key as (row: unknown) => unknown,
						op.result as (k: unknown, g: SyncQueryable<unknown>) => unknown
					)
					break
				}
				case 'aggregateBy': {
					sync = (
						sync as unknown as {
							aggregateBy(
								k: (r: unknown) => unknown,
								s: unknown,
								f: (a: unknown, r: unknown) => unknown
							): SyncQueryable<unknown>
						}
					).aggregateBy(
						op.key as (row: unknown) => unknown,
						op.seed as unknown,
						op.func as (a: unknown, r: unknown) => unknown
					)
					break
				}
				case 'countBy': {
					sync = sync.countBy(
						op.key as (row: unknown) => never
					) as unknown as SyncQueryable<unknown>
					break
				}
			}
		}
		return sync.toArray()
	}
	toArray(): Promise<Entry[]> {
		return this.executePipeline() as Promise<Entry[]>
	}
	async *[Symbol.asyncIterator](): AsyncGenerator<Entry, void, void> {
		const rows = await this.executePipeline()
		for (const row of rows) yield row as Entry
	}
	private filtered(
		predicate: Predicate<Entry> | null | undefined,
		op: string
	): IndexedDbQueryable<Entry> {
		const filter = normalizeOptionalPredicate(predicate, op)
		if (!filter) return this
		// Normalize the ORIGINAL predicate to IR (functions compile via
		// parsePredicate, objects via partialToDbValue) and pair it with the
		// already-normalized matcher. `where(filter)` cannot be reused here:
		// the compiled closure is not parseable source.
		const parsed =
			typeof predicate === 'function'
				? parsePredicate(predicate)
				: partialToDbValue(predicate as Partial<Entry>)
		return this.cloneWith({
			kind: 'where',
			run: filter as (row: never) => boolean,
			parsed,
		})
	}
	async first(predicate?: Predicate<Entry>): Promise<Entry> {
		const q = this.filtered(predicate, 'first')
		const rows = await q.cloneWith({ kind: 'take', n: 1 }).executePipeline()
		if (rows.length === 0) throwEmpty('first')
		return rows[0] as Entry
	}
	firstOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Promise<Entry | null> {
		return firstOrDefaultImpl(this, predicate, dft)
	}
	async single(predicate?: Predicate<Entry>): Promise<Entry> {
		const q = this.filtered(predicate, 'single')
		const rows = await q.cloneWith({ kind: 'take', n: 2 }).executePipeline()
		if (rows.length === 0) throwEmpty('single')
		if (rows.length > 1) throwMoreThanOne('single')
		return rows[0] as Entry
	}
	singleOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Promise<Entry | null> {
		return singleOrDefaultImpl(this, predicate, dft)
	}
	async last(predicate?: Predicate<Entry>): Promise<Entry> {
		const q = this.filtered(predicate, 'last')
		const rows = await q.executePipeline()
		if (rows.length === 0) throwEmpty('last')
		return rows[rows.length - 1] as Entry
	}
	lastOrDefault(predicate?: Predicate<Entry> | null, dft?: Entry | null): Promise<Entry | null> {
		return lastOrDefaultImpl(this, predicate, dft)
	}
	async elementAt(index: number): Promise<Entry> {
		validateIndexArg('elementAt', index)
		const rows = await this.cloneWith({ kind: 'take', n: index + 1 }).executePipeline()
		if (index >= rows.length) throwOutOfRange(index)
		return rows[index] as Entry
	}
	elementAtOrDefault(index: number, dft?: Entry | null): Promise<Entry | null> {
		return elementAtOrDefaultImpl(this, index, dft)
	}
	async any(predicate?: Predicate<Entry>): Promise<boolean> {
		const q = this.filtered(predicate, 'any')
		return (await q.cloneWith({ kind: 'take', n: 1 }).executePipeline()).length > 0
	}
	async all(predicate: Predicate<Entry>): Promise<boolean> {
		const filter = normalizeRequiredPredicate(predicate, 'all')
		for (const row of await this.executePipeline())
			if (!(filter as (r: unknown) => boolean)(row)) return false
		return true
	}
	async contains(value: Entry): Promise<boolean> {
		const k = stableKey(value)
		return (await this.executePipeline()).some((r) => stableKey(r) === k)
	}
	async sequenceEqual(other: Queryable<Entry> | IterableRoot<Entry>): Promise<boolean> {
		assertReadableQueryable(other, 'sequenceEqual')
		const a = await this.executePipeline()
		const b = await materializeOther(other)
		if (a.length !== b.length) return false
		return a.every((v, i) => stableKey(v) === stableKey(b[i]))
	}
	concat(other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		assertReadableQueryable(other, 'concat')
		return this.cloneWith({ kind: 'concat', rows: () => materializeOther(other) })
	}
	union(other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		assertReadableQueryable(other, 'union')
		return this.cloneWith({ kind: 'set', op: 'union', rows: () => materializeOther(other) })
	}
	unionBy<Key>(
		other: Queryable<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		assertReadableQueryable(other, 'unionBy')
		return this.cloneWith({
			kind: 'setBy',
			op: 'union',
			rows: () => materializeOther(other),
			key: keySelector as (row: never) => unknown,
		})
	}
	intersect(other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		assertReadableQueryable(other, 'intersect')
		return this.cloneWith({ kind: 'set', op: 'intersect', rows: () => materializeOther(other) })
	}
	intersectBy<Key>(
		other: Queryable<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		assertReadableQueryable(other, 'intersectBy')
		return this.cloneWith({
			kind: 'setBy',
			op: 'intersect',
			rows: () => materializeOther(other),
			key: keySelector as (row: never) => unknown,
		})
	}
	except(other: Queryable<Entry> | IterableRoot<Entry>): Queryable<Entry> {
		assertReadableQueryable(other, 'except')
		return this.cloneWith({ kind: 'set', op: 'except', rows: () => materializeOther(other) })
	}
	exceptBy<Key>(
		other: Queryable<Entry> | IterableRoot<Entry>,
		keySelector: (entry: Entry) => Key
	): Queryable<Entry> {
		assertReadableQueryable(other, 'exceptBy')
		return this.cloneWith({
			kind: 'setBy',
			op: 'except',
			rows: () => materializeOther(other),
			key: keySelector as (row: never) => unknown,
		})
	}
	distinctBy<Key>(keySelector: (entry: Entry) => Key): Queryable<Entry> {
		return this.cloneWith({ kind: 'distinctBy', run: keySelector as (row: never) => unknown })
	}
	reverse(): Queryable<Entry> {
		if (!this.ops.some((o) => o.kind === 'order'))
			throw new Error(
				'reverse() without ordering is not supported on IndexedDB: add orderBy() first or materialize with toArray() first'
			)
		return this.cloneWith({ kind: 'reverse' })
	}
	groupJoin<Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner>,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, group: SyncQueryable<Inner>) => Result
	): Queryable<Result> {
		assertReadableQueryable(inner, 'groupJoin')
		return this.cloneAs<Result>([
			...this.ops,
			{
				kind: 'groupJoin',
				inner: () => materializeOther(inner),
				outerKey: outerKey as (row: never) => unknown,
				innerKey: innerKey as unknown as (row: unknown) => unknown,
				result: result as unknown as (o: never, g: SyncQueryable<unknown>) => unknown,
			},
		])
	}
	selectMany<Output>(
		_selector: (entry: Entry) => SyncQueryable<Output> | Output[] | Iterable<Output>
	): Queryable<Output> {
		throw new Error(
			'selectMany() is not supported on IndexedDB: there is no nested collection per row — use join or materialize with toArray() first'
		)
	}
	orderBy(selector: (entry: Entry) => unknown): Queryable<Entry> {
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: selector as (row: never) => unknown, direction: 'asc' }],
		})
	}
	orderByDescending(selector: (entry: Entry) => unknown): Queryable<Entry> {
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: selector as (row: never) => unknown, direction: 'desc' }],
		})
	}
	thenBy(selector: (entry: Entry) => unknown): Queryable<Entry> {
		const last = this.ops[this.ops.length - 1]
		if (last?.kind === 'order')
			return new IndexedDbQueryable<Entry>(
				this.config,
				this.storeName,
				[
					...this.ops.slice(0, -1),
					{
						kind: 'order',
						orders: [
							...last.orders,
							{ run: selector as (row: never) => unknown, direction: 'asc' as const },
						],
					},
				],
				this.owner,
				this.diagnostics
			)
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: selector as (row: never) => unknown, direction: 'asc' }],
		})
	}
	thenByDescending(selector: (entry: Entry) => unknown): Queryable<Entry> {
		const last = this.ops[this.ops.length - 1]
		if (last?.kind === 'order')
			return new IndexedDbQueryable<Entry>(
				this.config,
				this.storeName,
				[
					...this.ops.slice(0, -1),
					{
						kind: 'order',
						orders: [
							...last.orders,
							{ run: selector as (row: never) => unknown, direction: 'desc' as const },
						],
					},
				],
				this.owner,
				this.diagnostics
			)
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: selector as (row: never) => unknown, direction: 'desc' }],
		})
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
		return this.cloneWith({ kind: 'distinct' })
	}
	join<Inner, Key, Result>(
		inner: Queryable<Inner> | IterableRoot<Inner> | string,
		outerKey: (entry: Entry) => Key,
		innerKey: (inner: Inner) => Key,
		result: (outer: Entry, inner: Inner | null) => Result,
		mode: JoinKind = 'inner'
	): Queryable<Result> {
		assertReadableQueryable(inner, 'join')
		if (typeof inner === 'string')
			throw new Error(
				'IndexedDB join by store name is not supported: pass a Queryable, an Iterable, or the rows from another store query first'
			)
		return this.cloneAs<Result>([
			...this.ops,
			{
				kind: 'join',
				inner: () => materializeOther(inner),
				outerKey: outerKey as (row: never) => unknown,
				innerKey: innerKey as unknown as (row: unknown) => unknown,
				result: result as unknown as (o: never, i: unknown) => unknown,
				mode,
			},
		])
	}
	groupBy<Key extends LxValue, Result>(
		keySelector: (entry: Entry) => Key,
		resultSelector: (key: Key, entries: SyncQueryable<Entry>) => Result
	): Queryable<Result> {
		return this.cloneAs<Result>([
			...this.ops,
			{
				kind: 'groupBy',
				key: keySelector as (row: never) => unknown,
				result: resultSelector as unknown as (k: never, g: SyncQueryable<never>) => unknown,
			},
		])
	}
	aggregateBy<Key, Acc>(
		keySelector: (entry: Entry) => Key,
		seed: Acc,
		func: (acc: Acc, entry: Entry) => Acc
	): Queryable<{ key: Key; value: Acc }> {
		return this.cloneAs<{ key: Key; value: Acc }>([
			...this.ops,
			{
				kind: 'aggregateBy',
				key: keySelector as (row: never) => unknown,
				seed,
				func: func as (a: never, r: never) => unknown,
			},
		])
	}
	defaultIfEmpty(dft?: Entry): Queryable<Entry> {
		return this.cloneWith({ kind: 'defaultIfEmpty', dft, hasDefault: dft !== undefined })
	}
	order(): Queryable<Entry> {
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: ((x: never) => x) as (row: never) => unknown, direction: 'asc' }],
		})
	}
	orderDescending(): Queryable<Entry> {
		return this.cloneWith({
			kind: 'order',
			orders: [{ run: ((x: never) => x) as (row: never) => unknown, direction: 'desc' }],
		})
	}
	countBy<Key>(keySelector: (entry: Entry) => Key): Queryable<{ key: Key; count: number }> {
		return this.cloneAs<{ key: Key; count: number }>([
			...this.ops,
			{ kind: 'countBy', key: keySelector as (row: never) => unknown },
		])
	}
	toDictionary<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Promise<Map<Key, Element>> {
		return this.executePipeline().then((rows) =>
			buildDictionary(rows, keySelector as (r: unknown) => Key, elementSelector as never)
		)
	}
	toLookup<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Promise<Map<Key, Element[]>> {
		return this.executePipeline().then((rows) =>
			buildLookup(rows, keySelector as (r: unknown) => Key, elementSelector as never)
		)
	}
	toHashSet(): Promise<Set<Entry>> {
		return this.executePipeline().then((rows) => buildHashSet(rows) as Set<Entry>)
	}
	toList(): Promise<Entry[]> {
		return this.toArray()
	}
	cast<Output>(fn: (entry: Entry) => Output): Queryable<Output> {
		return this.cloneAs<Output>([...this.ops, { kind: 'cast', run: fn as (row: never) => unknown }])
	}
	ofType<Output extends Entry>(guard: (entry: Entry) => entry is Output): Queryable<Output> {
		return this.cloneAs<Output>([
			...this.ops,
			{ kind: 'ofType', run: guard as (row: never) => boolean },
		])
	}
	count(predicate?: Predicate<Entry>): Promise<number> {
		const q = this.filtered(predicate, 'count')
		return q.executePipeline().then((rows) => rows.length)
	}
	longCount(predicate?: Predicate<Entry>): Promise<number> {
		return this.count(predicate)
	}
	sum(): Promise<number>
	sum(selector: (entry: Entry) => number): Promise<number>
	sum(selector?: (entry: Entry) => number): Promise<number> {
		const sel = (selector ?? (((row: Entry) => row) as unknown as (entry: Entry) => number)) as (
			row: unknown
		) => number
		return this.executePipeline().then((rows): number => {
			let t = 0
			for (const r of rows) t += sel(r)
			return t
		})
	}
	avg(): Promise<number>
	avg(selector: (entry: Entry) => number): Promise<number>
	avg(selector?: (entry: Entry) => number): Promise<number> {
		const sel = (selector ?? (((row: Entry) => row) as unknown as (entry: Entry) => number)) as (
			row: unknown
		) => number
		return this.executePipeline().then((rows) => {
			let t = 0
			for (const r of rows) t += sel(r)
			if (rows.length === 0) throwEmpty('avg')
			return t / rows.length
		})
	}
	average(): Promise<number>
	average(selector: (entry: Entry) => number): Promise<number>
	average(selector?: (entry: Entry) => number): Promise<number> {
		return this.avg(selector as (entry: Entry) => number)
	}
	min(): Promise<number>
	min(selector: (entry: Entry) => number): Promise<number>
	min(selector?: (entry: Entry) => number): Promise<number> {
		const sel = (selector ?? (((row: Entry) => row) as unknown as (entry: Entry) => number)) as (
			row: unknown
		) => number
		return this.executePipeline().then((rows) => {
			let b: number | null = null
			for (const r of rows) {
				const v = sel(r)
				if (b === null || v < b) b = v
			}
			if (b === null) throwEmpty('min')
			return b
		})
	}
	max(): Promise<number>
	max(selector: (entry: Entry) => number): Promise<number>
	max(selector?: (entry: Entry) => number): Promise<number> {
		const sel = (selector ?? (((row: Entry) => row) as unknown as (entry: Entry) => number)) as (
			row: unknown
		) => number
		return this.executePipeline().then((rows) => {
			let b: number | null = null
			for (const r of rows) {
				const v = sel(r)
				if (b === null || v > b) b = v
			}
			if (b === null) throwEmpty('max')
			return b
		})
	}
	minBy<Key>(keySelector: (entry: Entry) => Key): Promise<Entry | null> {
		return this.executePipeline().then((rows) => {
			let best: unknown = null
			let bestK: unknown
			let seen = false
			for (const r of rows) {
				const k = (keySelector as (x: unknown) => unknown)(r)
				if (!seen || compareValues2(k, bestK) < 0) {
					best = r
					bestK = k
					seen = true
				}
			}
			return (best ?? null) as Entry | null
		})
	}
	maxBy<Key>(keySelector: (entry: Entry) => Key): Promise<Entry | null> {
		return this.executePipeline().then((rows) => {
			let best: unknown = null
			let bestK: unknown
			let seen = false
			for (const r of rows) {
				const k = (keySelector as (x: unknown) => unknown)(r)
				if (!seen || compareValues2(k, bestK) > 0) {
					best = r
					bestK = k
					seen = true
				}
			}
			return (best ?? null) as Entry | null
		})
	}
	aggregate<Acc>(
		seed: Acc,
		func: (acc: Acc, entry: Entry) => Acc,
		resultSelector?: (acc: Acc) => unknown
	): Promise<unknown> {
		return this.executePipeline().then((rows) => {
			let acc = seed
			for (const r of rows) acc = func(acc, r as Entry)
			return resultSelector ? resultSelector(acc) : acc
		})
	}
}
function compareValues2(a: unknown, b: unknown): number {
	if (a === b) return 0
	if (a == null) return -1
	if (b == null) return 1
	if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : 1
	if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0
	return 0
}
function applyOrders(
	sync: SyncQueryable<unknown>,
	orders: { run: (row: never) => unknown; direction: 'asc' | 'desc' }[]
): SyncQueryable<unknown> {
	const first = orders[0]
	let out =
		first.direction === 'asc'
			? sync.orderBy(first.run as (row: unknown) => unknown)
			: sync.orderByDescending(first.run as (row: unknown) => unknown)
	// thenBy chains on the same order stage
	void compareBy
	void MemQueryable
	void idbFactory
	for (const o of orders.slice(1)) {
		const cur = out as unknown as {
			thenBy(s: (r: unknown) => unknown): SyncQueryable<unknown>
			thenByDescending(s: (r: unknown) => unknown): SyncQueryable<unknown>
		}
		out =
			o.direction === 'asc'
				? cur.thenBy(o.run as (row: unknown) => unknown)
				: cur.thenByDescending(o.run as (row: unknown) => unknown)
	}
	return out
}
