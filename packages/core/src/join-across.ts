import {
	assertIterableRoot,
	type JoinKind,
	type Queryable,
	type SyncQueryable,
	stableKey,
} from './query'
import { assertReadableQueryable } from './write-only-common'

export type JoinAcrossSource<Entry> = Iterable<Entry> | SyncQueryable<Entry> | Queryable<Entry>

export interface JoinAcrossLimits {
	maxOuterRows?: number
	maxInnerRows?: number
	maxTransferredRows?: number
	maxTransferredBytes?: number
	maxBatches?: number
	maxIntermediateRows?: number
	maxRows?: number
}

export type JoinAcrossStrategyKind = 'auto' | 'local' | 'scalar-keys' | 'inline'

export interface JoinAcrossMetrics {
	strategy: Exclude<JoinAcrossStrategyKind, 'auto'>
	outerRows: number
	innerRows: number
	transferredRows: number
	transferredBytes: number
	roundTrips: number
	batches: number
	outputRows: number
}

export interface JoinAcrossDetailed<Row> {
	rows: Row[]
	strategy: Exclude<JoinAcrossStrategyKind, 'auto'>
	metrics: JoinAcrossMetrics
}

export interface JoinAcrossOptions {
	mode?: JoinKind
	match?: (outer: never, inner: never) => boolean
	allowTransfer?: boolean
	strategy?: JoinAcrossStrategyKind
	limits?: JoinAcrossLimits
	knownOuterSize?: number
	knownInnerSize?: number
	estimatedOuterSize?: number
	estimatedInnerSize?: number
	estimatedFanout?: number
	onMetrics?: (metrics: JoinAcrossMetrics) => void
}

function assertFiniteLimit(name: string, value: number | undefined): void {
	if (value === undefined) return
	if (!Number.isInteger(value) || value < 0 || !Number.isFinite(value)) {
		throw new Error(`joinAcross limits.${name} must be a finite non-negative integer, got ${value}`)
	}
}

export type NormalizedJoinLimits = {
	maxOuterRows: number
	maxInnerRows: number
	maxTransferredRows: number
	maxTransferredBytes: number
	maxBatches: number
	maxIntermediateRows: number
	maxRows: number
}

export function normalizeJoinLimits(limits: JoinAcrossLimits | undefined): NormalizedJoinLimits {
	const l = limits ?? {}
	for (const [k, v] of Object.entries(l)) assertFiniteLimit(k, v as number | undefined)
	return {
		maxOuterRows: l.maxOuterRows ?? 100_000,
		maxInnerRows: l.maxInnerRows ?? 100_000,
		maxTransferredRows: l.maxTransferredRows ?? 10_000,
		maxTransferredBytes: l.maxTransferredBytes ?? 1_000_000,
		maxBatches: l.maxBatches ?? 50,
		maxIntermediateRows: l.maxIntermediateRows ?? 500_000,
		maxRows: l.maxRows ?? 500_000,
	}
}

function isAsyncQueryableLike(value: unknown): value is Queryable<never> {
	if (value == null) return false
	if (typeof (value as Queryable<never>).toArray !== 'function') return false
	// Knex queryables are async-iterable too; plain sync pipelines expose `where`.
	if (typeof (value as { where?: unknown }).where === 'function') return false
	if (typeof (value as Iterable<never>)[Symbol.iterator] === 'function') return false
	return true
}

function isSyncQueryableLike(value: unknown): value is SyncQueryable<never> {
	return (
		value != null &&
		typeof (value as SyncQueryable<never>).toArray === 'function' &&
		typeof (value as SyncQueryable<never>).where === 'function'
	)
}

export async function readJoinSource<Entry>(
	source: JoinAcrossSource<Entry>,
	budget: number,
	label: string
): Promise<Entry[]> {
	assertReadableQueryable(source, 'joinAcross')
	// Probe `toArray()`'s return shape, not the method set: Knex tables forward
	// `toArray`/`where` like sync pipelines but resolve a promise. A thenable
	// means async (Knex query/table, MemQueryable); a plain array means sync
	// (DirectQueryable). Anything else falls through to bounded iteration.
	const maybeToArray = (source as { toArray?: unknown }).toArray
	if (typeof maybeToArray === 'function') {
		const maybe = (maybeToArray as () => Promise<Entry[]> | Entry[]).call(source)
		if (maybe != null && typeof (maybe as Promise<Entry[]>).then === 'function') {
			const rows = await (maybe as Promise<Entry[]>)
			if (!Array.isArray(rows))
				throw new Error(`joinAcross ${label} source must materialize to an array.`)
			if (rows.length > budget) {
				throw new Error(
					`joinAcross ${label} budget exceeded: read ${rows.length} rows, limit ${budget} (no partial result returned).`
				)
			}
			return rows
		}
		if (Array.isArray(maybe)) {
			if (maybe.length > budget) {
				throw new Error(
					`joinAcross ${label} budget exceeded: read ${maybe.length} rows, limit ${budget} (no partial result returned).`
				)
			}
			return [...maybe]
		}
	}
	if (isSyncQueryableLike(source)) {
		const rows = (source as SyncQueryable<Entry>).toArray()
		if (rows.length > budget) {
			throw new Error(
				`joinAcross ${label} budget exceeded: read ${rows.length} rows, limit ${budget} (no partial result returned).`
			)
		}
		return [...rows]
	}
	if (isAsyncQueryableLike(source)) {
		const rows = await (source as Queryable<Entry>).toArray()
		if (!Array.isArray(rows))
			throw new Error(`joinAcross ${label} source must materialize to an array.`)
		if (rows.length > budget) {
			throw new Error(
				`joinAcross ${label} budget exceeded: read ${rows.length} rows, limit ${budget} (no partial result returned).`
			)
		}
		return rows
	}
	assertIterableRoot(source as Iterable<Entry>, 'joinAcross')
	const out: Entry[] = []
	for (const row of source as Iterable<Entry>) {
		out.push(row)
		if (out.length > budget) {
			throw new Error(
				`joinAcross ${label} budget exceeded: more than ${budget} rows (no partial result returned).`
			)
		}
	}
	return out
}

export function estimateTransferBytes(values: unknown[]): number {
	let total = 0
	for (const v of values) {
		if (typeof v === 'string') total += v.length
		else if (typeof v === 'number' || typeof v === 'boolean') total += 8
		else if (v === null || v === undefined) total += 4
		else total += JSON.stringify(v)?.length ?? 8
	}
	return total
}

export function checkTransferBudget(values: unknown[], limits: NormalizedJoinLimits): number {
	if (values.length > limits.maxTransferredRows) {
		throw new Error(
			`joinAcross transfer budget exceeded: ${values.length} rows to transfer, limit ${limits.maxTransferredRows} (no partial result returned).`
		)
	}
	const bytes = estimateTransferBytes(values)
	if (bytes > limits.maxTransferredBytes) {
		throw new Error(
			`joinAcross transfer budget exceeded: ~${bytes} bytes to transfer, limit ${limits.maxTransferredBytes} (no partial result returned).`
		)
	}
	return bytes
}

export function localJoinRows<Outer, Inner, Key, Result>(
	outerRows: Outer[],
	innerRows: Inner[],
	outerKey: (entry: Outer) => Key,
	innerKey: (inner: Inner) => Key,
	project: (outer: Outer, inner: Inner | null) => Result,
	options: { mode: JoinKind; match?: (outer: Outer, inner: Inner) => boolean },
	limits: NormalizedJoinLimits
): Result[] {
	const index = new Map<string, Inner[]>()
	for (const row of innerRows) {
		const k = stableKey(innerKey(row))
		const group = index.get(k)
		if (group) group.push(row)
		else index.set(k, [row])
	}
	const out: Result[] = []
	let pairs = 0
	for (const outer of outerRows) {
		const candidates = index.get(stableKey(outerKey(outer))) ?? []
		let emitted = 0
		for (const inner of candidates) {
			if (options.match && !options.match(outer, inner)) continue
			pairs++
			if (pairs > limits.maxIntermediateRows) {
				throw new Error(
					`joinAcross intermediate budget exceeded: more than ${limits.maxIntermediateRows} pairs (no partial result returned).`
				)
			}
			out.push(project(outer, inner))
			emitted++
			if (out.length > limits.maxRows) {
				throw new Error(
					`joinAcross output budget exceeded: more than ${limits.maxRows} rows (no partial result returned).`
				)
			}
		}
		if (emitted === 0 && options.mode === 'left') {
			out.push(project(outer, null))
			if (out.length > limits.maxRows) {
				throw new Error(
					`joinAcross output budget exceeded: more than ${limits.maxRows} rows (no partial result returned).`
				)
			}
		}
	}
	return out
}
export interface JoinPushdownCapable {
	__joinPushdownKind(kind: 'scalar-keys' | 'inline'): boolean
	__fetchByScalarKeys?<Row>(
		keys: unknown[],
		keySelector: (entry: Row) => unknown,
		options: { maxBatches: number; onBatch?: (size: number) => void }
	): Promise<Row[]>
	__fetchByInlineKeys?<Row>(spec: JoinAcrossInlineSpec<Row>): Promise<Row[]>
}

/** Cross-source boundary for one typed inline candidate fetch, before SQL. */
export interface JoinAcrossInlineSpec<Row = Record<string, unknown>> {
	/** Transfer-side rows read within transfer budgets (candidate filter domain). */
	rows: Row[]
	/** Raw key selectors over transfer (`innerKey`) and destination rows. */
	transferKey: (entry: never) => unknown
	destinationKey: (entry: never) => unknown
	/** Optional raw two-arg match `(outer, inner) => boolean`; additive when translatable. */
	match?: (outer: never, inner: never) => boolean
	mode: 'inner' | 'left'
	/** Destination-relative direction of this fetch. */
	pushDirection: 'outer-dest' | 'inner-dest'
	maxBatches: number
	onBatch?: (size: number) => void
}

/** Scalar key eligibility: single plain column vs structured/computed keys. */
export type ScalarKeyEligibility =
	| { eligible: true; column: string }
	| { eligible: false; reason: string }

/** Parsed destination key shape: one plain column (scalar strategy) or columns (inline). */
export type DestinationKeyShape =
	| { kind: 'scalar'; column: string }
	| { kind: 'composite'; columns: string[] }
	| { kind: 'identity' }
	| { kind: 'ineligible'; reason: string }

/**
 * Parse a raw destination key selector into its comparable column shape.
 *
 * A probe row is threaded through the selector to distinguish a scalar
 * column read (`(u) => u.dept` → `['dept']`) from a tuple key
 * (`(u) => [u.a, u.b]` → `['a', 'b']`) without depending on the core
 * expression parser. Only plain top-level column reads are eligible:
 * proxies track property access, and any computed structure (nested
 * objects, arithmetic, method calls) falls back with a reason.
 */
export function destinationKeyShapeOf(keySelector: (entry: never) => unknown): DestinationKeyShape {
	const proxied = new Set<object>()
	const pathOf = new WeakMap<object, string[]>()
	const makeProxy = (path: string[]): unknown => {
		const target = () => {}
		const p: unknown = new Proxy(target as object, {
			get(_t, prop) {
				if (typeof prop !== 'string') {
					return undefined
				}
				if (prop === 'then' || prop === 'toJSON' || prop === 'valueOf') {
					// Await/serialization probes mean the key is computed, not a column.
					return undefined
				}
				return makeProxy([...path, prop])
			},
			apply() {
				return undefined
			},
		})
		const obj = p as object
		proxied.add(obj)
		pathOf.set(obj, path)
		return p
	}
	const rootProxy = makeProxy([]) as Record<string, unknown>
	let key: unknown
	try {
		key = (keySelector as (entry: unknown) => unknown)(rootProxy as never)
	} catch {
		return { kind: 'ineligible', reason: 'key selector threw on a probe row' }
	}
	const columnsOf = (value: unknown): string[] | null => {
		// Tuple keys materialize as an array of per-column proxies captured
		// at GET time (each element is the proxy returned for `u.a`, `u.b`).
		// Anything else (literals, computed values, nested structures) is
		// ineligible — only plain top-level column reads participate in SQL.
		if (Array.isArray(value)) {
			const cols: string[] = []
			for (const element of value) {
				if (
					element !== null &&
					(typeof element === 'object' || typeof element === 'function') &&
					proxied.has(element as object)
				) {
					const path = pathOf.get(element as object)
					if (path === undefined || path.length !== 1) return null
					cols.push(path[0])
				} else {
					return null
				}
			}
			return cols
		}
		if (
			value !== null &&
			(typeof value === 'object' || typeof value === 'function') &&
			proxied.has(value as object)
		) {
			const path = pathOf.get(value as object)
			if (path === undefined || path.length !== 1) return null
			return [path[0]]
		}
		return null
	}
	const columns = columnsOf(key)
	if (columns !== null && columns.length > 0) {
		return columns.length === 1
			? { kind: 'scalar', column: columns[0] }
			: { kind: 'composite', columns }
	}
	// Identity keys (`(x) => x` over scalar rows) read the row itself: they
	// join on the row's scalar value. Distinguish from computed keys by the
	// empty-path root proxy.
	if (
		key !== null &&
		(typeof key === 'object' || typeof key === 'function') &&
		proxied.has(key as object) &&
		(pathOf.get(key as object) ?? []).length === 0
	) {
		return { kind: 'identity' }
	}
	// Literals and computed values are not destination-driven keys.
	return {
		kind: 'ineligible',
		reason: 'computed or composite keys need the inline strategy or local join',
	}
}

export function scalarKeyEligibility(parsed: unknown): ScalarKeyEligibility {
	const v = parsed as { name?: unknown } | null
	if (
		parsed != null &&
		typeof parsed === 'object' &&
		typeof (v as { name?: unknown }).name === 'string'
	) {
		const name = (v as { name: string }).name
		if (!name.startsWith('__')) return { eligible: true, column: name }
		return { eligible: false, reason: `scoped key '${name}' is not a plain destination column` }
	}
	return {
		eligible: false,
		reason: 'computed or composite keys need the inline strategy or local join',
	}
}

export function pushdownCapableOf(source: unknown): JoinPushdownCapable | null {
	if (source == null || (typeof source !== 'object' && typeof source !== 'function')) return null
	const cand = source as Partial<JoinPushdownCapable> & { __query?: unknown; toQueryable?: unknown }
	if (typeof cand.__joinPushdownKind === 'function') return cand as JoinPushdownCapable
	// Knex tables forward reads to an internal KnexQueryable (`__query`).
	// Probe the backing pipeline so `provider.from()` roots advertise pushdown.
	if (cand.__query != null) {
		const inner = pushdownCapableOf(cand.__query)
		if (inner) return inner
	}
	if (typeof cand.toQueryable === 'function') {
		try {
			const inner = pushdownCapableOf((cand.toQueryable as () => unknown)())
			if (inner) return inner
		} catch {
			// ignore probe failures; fall through to null
		}
	}
	return null
}

export function chooseJoinStrategy(options: {
	allowTransfer: boolean
	explicit?: JoinAcrossStrategyKind
	outerPushdown: JoinPushdownCapable | null
	innerPushdown: JoinPushdownCapable | null
	outerBound: number | null
	innerBound: number | null
	outerEstimate: number | null
	innerEstimate: number | null
	/** Key/match shape driving composite vs scalar pushdown choice. */
	pushShape?: 'scalar' | 'composite' | 'with-match'
	limits: NormalizedJoinLimits
}): { strategy: Exclude<JoinAcrossStrategyKind, 'auto'>; reason: string } {
	const explicit = options.explicit ?? 'auto'
	const outerSize = options.outerBound ?? options.outerEstimate
	const innerSize = options.innerBound ?? options.innerEstimate
	const fits = (n: number | null): boolean => n !== null && n <= options.limits.maxTransferredRows
	if (explicit !== 'auto') {
		if (!options.allowTransfer && explicit !== 'local') {
			throw new Error(
				`joinAcross strategy '${explicit}' requires transfer: pass allowTransfer: true, or use local.`
			)
		}
		if (explicit === 'local') return { strategy: 'local', reason: 'explicitly requested' }
		const outerOk = options.outerPushdown?.__joinPushdownKind(explicit) === true && fits(innerSize)
		const innerOk = options.innerPushdown?.__joinPushdownKind(explicit) === true && fits(outerSize)
		if (!outerOk && !innerOk) {
			throw new Error(
				`joinAcross strategy '${explicit}' unavailable: no destination advertises it within ` +
					`transfer limits (outer~${outerSize ?? 'unknown'}, inner~${innerSize ?? 'unknown'}).`
			)
		}
		return { strategy: explicit, reason: 'explicitly requested' }
	}
	if (!options.allowTransfer) return { strategy: 'local', reason: 'transfer not authorized' }
	const outerInline = options.outerPushdown?.__joinPushdownKind('inline') === true
	const innerInline = options.innerPushdown?.__joinPushdownKind('inline') === true
	if (options.pushShape === 'composite' || options.pushShape === 'with-match') {
		if (innerSize !== null && fits(innerSize) && outerInline) {
			return { strategy: 'inline', reason: `inner small (~${innerSize})` }
		}
		if (outerSize !== null && fits(outerSize) && innerInline) {
			return { strategy: 'inline', reason: `outer small (~${outerSize})` }
		}
		return { strategy: 'local', reason: 'no inline-capable destination within limits' }
	}
	if (
		innerSize !== null &&
		fits(innerSize) &&
		options.outerPushdown?.__joinPushdownKind('scalar-keys') === true
	) {
		return { strategy: 'scalar-keys', reason: `inner small (~${innerSize})` }
	}
	if (
		outerSize !== null &&
		fits(outerSize) &&
		options.innerPushdown?.__joinPushdownKind('scalar-keys') === true
	) {
		return { strategy: 'scalar-keys', reason: `outer small (~${outerSize})` }
	}
	if (innerSize !== null && fits(innerSize) && outerInline) {
		return { strategy: 'inline', reason: `inner small (~${innerSize})` }
	}
	if (outerSize !== null && fits(outerSize) && innerInline) {
		return { strategy: 'inline', reason: `outer small (~${outerSize})` }
	}
	return { strategy: 'local', reason: 'no eligible pushdown' }
}

function knownLengthOf<Entry>(
	source: JoinAcrossSource<Entry>,
	known: number | undefined
): number | null {
	if (known !== undefined) return known
	if (Array.isArray(source)) return source.length
	const maybeAsync = (source as unknown as { [Symbol.asyncIterator]?: unknown })[
		Symbol.asyncIterator
	]
	if (typeof maybeAsync === 'function') return null
	if (isSyncQueryableLike(source)) return (source as SyncQueryable<Entry>).toArray().length
	return null
}

export async function joinAcrossDetailed<Outer, Inner, Key, Result>(
	outer: JoinAcrossSource<Outer>,
	inner: JoinAcrossSource<Inner>,
	outerKey: (entry: Outer) => Key,
	innerKey: (inner: Inner) => Key,
	project: (outer: Outer, inner: Inner | null) => Result,
	options: JoinAcrossOptions = {}
): Promise<JoinAcrossDetailed<Result>> {
	const mode = options.mode ?? 'inner'
	if (mode !== 'inner' && mode !== 'left') {
		throw new Error(`joinAcross mode must be 'inner' or 'left', got ${String(mode)}`)
	}
	const limits = normalizeJoinLimits(options.limits)
	const allowTransfer = options.allowTransfer ?? false
	const match = options.match as ((outer: Outer, inner: Inner) => boolean) | undefined
	const outerBound = knownLengthOf(outer, options.knownOuterSize)
	const innerBound = knownLengthOf(inner, options.knownInnerSize)
	// Composite tuple keys always need inline (scalar membership cannot
	// express them); scalar shapes may carry an additional translatable match.
	const probeShape = (() => {
		try {
			return destinationKeyShapeOf(outerKey as (entry: never) => unknown)
		} catch {
			return { kind: 'ineligible', reason: 'key probe failed' } as const
		}
	})()
	const probeTransfer = (() => {
		try {
			return destinationKeyShapeOf(innerKey as (entry: never) => unknown)
		} catch {
			return { kind: 'ineligible', reason: 'key probe failed' } as const
		}
	})()
	const needsInline =
		probeShape.kind === 'composite' ||
		probeTransfer.kind === 'composite' ||
		probeShape.kind === 'identity' ||
		probeTransfer.kind === 'identity'
	const pushShape = needsInline ? 'composite' : match !== undefined ? 'with-match' : 'scalar'
	const choice = chooseJoinStrategy({
		allowTransfer,
		explicit: options.strategy,
		outerPushdown: pushdownCapableOf(outer),
		innerPushdown: pushdownCapableOf(inner),
		outerBound,
		innerBound,
		outerEstimate: options.estimatedOuterSize ?? null,
		innerEstimate: options.estimatedInnerSize ?? null,
		pushShape,
		limits,
	})
	if (outerBound === 0) {
		const metrics: JoinAcrossMetrics = {
			strategy: choice.strategy,
			outerRows: 0,
			innerRows: 0,
			transferredRows: 0,
			transferredBytes: 0,
			roundTrips: 0,
			batches: 0,
			outputRows: 0,
		}
		options.onMetrics?.(metrics)
		return { rows: [], strategy: choice.strategy, metrics }
	}
	const runLocal = async (): Promise<JoinAcrossDetailed<Result>> => {
		const [outerRows, innerRows] = await Promise.all([
			readJoinSource(outer, limits.maxOuterRows, 'outer'),
			readJoinSource(inner, limits.maxInnerRows, 'inner'),
		])
		if (innerRows.length === 0) {
			if (mode === 'inner') {
				const metrics: JoinAcrossMetrics = {
					strategy: 'local',
					outerRows: outerRows.length,
					innerRows: 0,
					transferredRows: 0,
					transferredBytes: 0,
					roundTrips: 2,
					batches: 0,
					outputRows: 0,
				}
				options.onMetrics?.(metrics)
				return { rows: [], strategy: 'local', metrics }
			}
			if (outerRows.length > limits.maxRows) {
				throw new Error(
					`joinAcross output budget exceeded: more than ${limits.maxRows} rows (no partial).`
				)
			}
			const rows = outerRows.map((o) => project(o, null))
			const metrics: JoinAcrossMetrics = {
				strategy: 'local',
				outerRows: outerRows.length,
				innerRows: 0,
				transferredRows: 0,
				transferredBytes: 0,
				roundTrips: 2,
				batches: 0,
				outputRows: rows.length,
			}
			options.onMetrics?.(metrics)
			return { rows, strategy: 'local', metrics }
		}
		const rows = localJoinRows(
			outerRows,
			innerRows,
			outerKey,
			innerKey,
			project,
			{ mode, match },
			limits
		)
		const metrics: JoinAcrossMetrics = {
			strategy: 'local',
			outerRows: outerRows.length,
			innerRows: innerRows.length,
			transferredRows: 0,
			transferredBytes: 0,
			roundTrips: 2,
			batches: 0,
			outputRows: rows.length,
		}
		options.onMetrics?.(metrics)
		return { rows, strategy: 'local', metrics }
	}
	if (choice.strategy === 'local' || !allowTransfer) return runLocal()
	try {
		return await runPushdown(outer, inner, outerKey, innerKey, project, { mode, match }, limits, {
			pushChoice: choice.strategy as 'scalar-keys' | 'inline',
			outerPushdown: pushdownCapableOf(outer),
			innerPushdown: pushdownCapableOf(inner),
			outerBound,
			innerBound,
			onMetrics: options.onMetrics,
		})
	} catch (e) {
		if (options.strategy && options.strategy !== 'auto') throw e
		return runLocal()
	}
}

/** Transfer budget over full rows (inline ships typed rows, not extracted keys). */
function checkTransferBudgetRows(rows: unknown[], limits: NormalizedJoinLimits): number {
	if (rows.length > limits.maxTransferredRows) {
		throw new Error(
			`joinAcross transfer budget exceeded: ${rows.length} rows to transfer, limit ${limits.maxTransferredRows} (no partial result returned).`
		)
	}
	const bytes = estimateTransferBytes(rows)
	if (bytes > limits.maxTransferredBytes) {
		throw new Error(
			`joinAcross transfer budget exceeded: ~${bytes} bytes to transfer, limit ${limits.maxTransferredBytes} (no partial result returned).`
		)
	}
	return bytes
}

async function runPushdown<Outer, Inner, Key, Result>(
	outer: JoinAcrossSource<Outer>,
	inner: JoinAcrossSource<Inner>,
	outerKey: (entry: Outer) => Key,
	innerKey: (inner: Inner) => Key,
	project: (outer: Outer, inner: Inner | null) => Result,
	join: { mode: JoinKind; match?: (outer: Outer, inner: Inner) => boolean },
	limits: NormalizedJoinLimits,
	sel: {
		pushChoice: 'scalar-keys' | 'inline'
		outerPushdown: JoinPushdownCapable | null
		innerPushdown: JoinPushdownCapable | null
		outerBound: number | null
		innerBound: number | null
		onMetrics?: (metrics: JoinAcrossMetrics) => void
	}
): Promise<JoinAcrossDetailed<Result>> {
	if (sel.pushChoice === 'inline') {
		const order: Array<'outer-dest' | 'inner-dest'> =
			sel.outerPushdown?.__joinPushdownKind('inline') === true
				? ['outer-dest', 'inner-dest']
				: ['inner-dest', 'outer-dest']
		let lastError: unknown = null
		for (const dir of order) {
			try {
				if (dir === 'outer-dest' && sel.outerPushdown?.__fetchByInlineKeys) {
					return await inlineOuterJoin({
						destination: outer,
						push: sel.outerPushdown,
						transfer: inner,
						transferKey: innerKey,
						destinationKey: outerKey,
						project,
						join,
						limits,
						onMetrics: sel.onMetrics,
					})
				}
				if (dir === 'inner-dest' && sel.innerPushdown?.__fetchByInlineKeys) {
					return await inlineInnerJoin({
						destination: inner,
						push: sel.innerPushdown,
						transfer: outer,
						transferKey: outerKey,
						destinationKey: innerKey,
						project,
						join,
						limits,
						onMetrics: sel.onMetrics,
					})
				}
			} catch (e) {
				lastError = e
			}
		}
		throw (lastError ?? new Error(`joinAcross inline has no eligible destination`)) as Error
	}
	return runScalarPushdown(outer, inner, outerKey, innerKey, project, join, limits, sel)
}

async function inlineOuterJoin<Outer, Inner, Key, Result>(args: {
	destination: JoinAcrossSource<Outer>
	push: JoinPushdownCapable
	transfer: JoinAcrossSource<Inner>
	transferKey: (entry: Inner) => Key
	destinationKey: (entry: Outer) => Key
	project: (outer: Outer, inner: Inner | null) => Result
	join: { mode: JoinKind; match?: (outer: Outer, inner: Inner) => boolean }
	limits: NormalizedJoinLimits
	onMetrics?: (metrics: JoinAcrossMetrics) => void
}): Promise<JoinAcrossDetailed<Result>> {
	const hook = args.push.__fetchByInlineKeys
	if (!hook) throw new Error(`joinAcross inline has no fetch hook`)
	const transferRows = await readJoinSource(
		args.transfer,
		args.limits.maxTransferredRows,
		'transfer'
	)
	const bytes = checkTransferBudgetRows(transferRows, args.limits)
	let batches = 0
	const spec: JoinAcrossInlineSpec<Outer> = {
		rows: transferRows as unknown as Outer[],
		transferKey: args.transferKey as (entry: never) => unknown,
		destinationKey: args.destinationKey as (entry: never) => unknown,
		match: args.join.match as ((outer: never, inner: never) => boolean) | undefined,
		mode: args.join.mode,
		pushDirection: 'outer-dest',
		maxBatches: args.limits.maxBatches,
		onBatch: () => {
			batches++
		},
	}
	const candidates = await hook.bind(args.push)(spec)
	const rows = localJoinRows(
		candidates as Outer[],
		transferRows,
		args.destinationKey,
		args.transferKey,
		args.project as never,
		args.join as never,
		args.limits
	)
	const metrics: JoinAcrossMetrics = {
		strategy: 'inline',
		outerRows: candidates.length,
		innerRows: transferRows.length,
		transferredRows: transferRows.length,
		transferredBytes: bytes,
		roundTrips: batches + 1,
		batches,
		outputRows: rows.length,
	}
	args.onMetrics?.(metrics)
	return { rows: rows as Result[], strategy: 'inline', metrics }
}

async function inlineInnerJoin<Outer, Inner, Key, Result>(args: {
	destination: JoinAcrossSource<Inner>
	push: JoinPushdownCapable
	transfer: JoinAcrossSource<Outer>
	transferKey: (entry: Outer) => Key
	destinationKey: (entry: Inner) => Key
	project: (outer: Outer, inner: Inner | null) => Result
	join: { mode: JoinKind; match?: (outer: Outer, inner: Inner) => boolean }
	limits: NormalizedJoinLimits
	onMetrics?: (metrics: JoinAcrossMetrics) => void
}): Promise<JoinAcrossDetailed<Result>> {
	const hook = args.push.__fetchByInlineKeys
	if (!hook) throw new Error(`joinAcross inline has no fetch hook`)
	const outerRows = await readJoinSource(args.transfer, args.limits.maxOuterRows, 'outer')
	const bytes = checkTransferBudgetRows(outerRows, args.limits)
	let batches = 0
	const spec: JoinAcrossInlineSpec<Inner> = {
		rows: outerRows as unknown as Inner[],
		transferKey: args.transferKey as (entry: never) => unknown,
		destinationKey: args.destinationKey as (entry: never) => unknown,
		match: args.join.match as ((outer: never, inner: never) => boolean) | undefined,
		mode: args.join.mode,
		pushDirection: 'inner-dest',
		maxBatches: args.limits.maxBatches,
		onBatch: () => {
			batches++
		},
	}
	const candidates = await hook.bind(args.push)(spec)
	const rows = localJoinRows(
		outerRows,
		candidates as Inner[],
		args.transferKey,
		args.destinationKey,
		args.project,
		args.join,
		args.limits
	)
	const metrics: JoinAcrossMetrics = {
		strategy: 'inline',
		outerRows: outerRows.length,
		innerRows: candidates.length,
		transferredRows: outerRows.length,
		transferredBytes: bytes,
		roundTrips: batches + 1,
		batches,
		outputRows: rows.length,
	}
	args.onMetrics?.(metrics)
	return { rows, strategy: 'inline', metrics }
}

async function runScalarPushdown<Outer, Inner, Key, Result>(
	outer: JoinAcrossSource<Outer>,
	inner: JoinAcrossSource<Inner>,
	outerKey: (entry: Outer) => Key,
	innerKey: (inner: Inner) => Key,
	project: (outer: Outer, inner: Inner | null) => Result,
	join: { mode: JoinKind; match?: (outer: Outer, inner: Inner) => boolean },
	limits: NormalizedJoinLimits,
	sel: {
		outerPushdown: JoinPushdownCapable | null
		innerPushdown: JoinPushdownCapable | null
		outerBound: number | null
		innerBound: number | null
		onMetrics?: (metrics: JoinAcrossMetrics) => void
	}
): Promise<JoinAcrossDetailed<Result>> {
	const tryOuter = sel.outerPushdown?.__joinPushdownKind('scalar-keys') === true
	const tryInner = sel.innerPushdown?.__joinPushdownKind('scalar-keys') === true
	const order: Array<'outer-dest' | 'inner-dest'> = tryOuter
		? ['outer-dest', 'inner-dest']
		: ['inner-dest', 'outer-dest']
	void tryInner
	let lastError: unknown = null
	for (const dir of order) {
		try {
			if (dir === 'outer-dest' && sel.outerPushdown?.__fetchByScalarKeys) {
				return await scalarOuterJoin({
					destination: outer,
					push: sel.outerPushdown,
					transfer: inner,
					transferKey: innerKey,
					destinationKey: outerKey,
					project,
					join,
					limits,
					onMetrics: sel.onMetrics,
				})
			}
			if (dir === 'inner-dest' && sel.innerPushdown?.__fetchByScalarKeys) {
				return await scalarInnerJoin({
					destination: inner,
					push: sel.innerPushdown,
					transfer: outer,
					transferKey: outerKey,
					destinationKey: innerKey,
					project,
					join,
					limits,
					onMetrics: sel.onMetrics,
				})
			}
		} catch (e) {
			lastError = e
		}
	}
	throw (lastError ?? new Error(`joinAcross scalar-keys has no eligible destination`)) as Error

	function dedupeScalarKeys<Key>(rows: unknown[], keyOf: (row: unknown) => Key): unknown[] {
		const seen = new Set<string>()
		const keys: unknown[] = []
		for (const row of rows) {
			const key = keyOf(row)
			if (key === null || key === undefined) continue
			const t = typeof key
			if (t !== 'number' && t !== 'string' && t !== 'boolean') {
				throw new Error(
					`joinAcross scalar-keys needs scalar keys; got ${Array.isArray(key) ? 'array' : t}. Use local.`
				)
			}
			const hash = stableKey(key)
			if (seen.has(hash)) continue
			seen.add(hash)
			keys.push(key)
		}
		return keys
	}

	async function scalarOuterJoin<Outer, Inner, Key, Result>(args: {
		destination: JoinAcrossSource<Outer>
		push: JoinPushdownCapable
		transfer: JoinAcrossSource<Inner>
		transferKey: (entry: Inner) => Key
		destinationKey: (entry: Outer) => Key
		project: (outer: Outer, inner: Inner | null) => Result
		join: { mode: JoinKind; match?: (outer: Outer, inner: Inner) => boolean }
		limits: NormalizedJoinLimits
		onMetrics?: (metrics: JoinAcrossMetrics) => void
	}): Promise<JoinAcrossDetailed<Result>> {
		const transferRows = await readJoinSource(
			args.transfer,
			args.limits.maxTransferredRows,
			'transfer'
		)
		const keys = dedupeScalarKeys(transferRows, args.transferKey as (row: unknown) => Key)
		const bytes = checkTransferBudget(keys, args.limits)
		let batches = 0
		const hookOuter = args.push.__fetchByScalarKeys as unknown as (
			keys: unknown[],
			sel: (e: Outer) => unknown,
			opts: { maxBatches: number; onBatch?: (n: number) => void }
		) => Promise<Outer[]>
		if (!hookOuter) throw new Error(`joinAcross scalar-keys has no fetch hook`)
		const candidates = await hookOuter.bind(args.push)(
			keys,
			args.destinationKey as (entry: Outer) => unknown,
			{
				maxBatches: args.limits.maxBatches,
				onBatch: () => {
					batches++
				},
			}
		)
		const rows = localJoinRows(
			candidates,
			transferRows,
			args.destinationKey,
			args.transferKey,
			args.project as never,
			args.join as never,
			args.limits
		)
		const metrics: JoinAcrossMetrics = {
			strategy: 'scalar-keys',
			outerRows: candidates.length,
			innerRows: transferRows.length,
			transferredRows: keys.length,
			transferredBytes: bytes,
			roundTrips: batches + 1,
			batches,
			outputRows: rows.length,
		}
		args.onMetrics?.(metrics)
		return { rows: rows as Result[], strategy: 'scalar-keys', metrics }
	}

	async function scalarInnerJoin<Outer, Inner, Key, Result>(args: {
		destination: JoinAcrossSource<Inner>
		push: JoinPushdownCapable
		transfer: JoinAcrossSource<Outer>
		transferKey: (entry: Outer) => Key
		destinationKey: (entry: Inner) => Key
		project: (outer: Outer, inner: Inner | null) => Result
		join: { mode: JoinKind; match?: (outer: Outer, inner: Inner) => boolean }
		limits: NormalizedJoinLimits
		onMetrics?: (metrics: JoinAcrossMetrics) => void
	}): Promise<JoinAcrossDetailed<Result>> {
		const outerRows = await readJoinSource(args.transfer, args.limits.maxOuterRows, 'outer')
		const keys = dedupeScalarKeys(outerRows, args.transferKey as (row: unknown) => Key)
		const bytes = checkTransferBudget(keys, args.limits)
		let batches = 0
		const hookInner = args.push.__fetchByScalarKeys as unknown as (
			keys: unknown[],
			sel: (e: Inner) => unknown,
			opts: { maxBatches: number; onBatch?: (n: number) => void }
		) => Promise<Inner[]>
		if (!hookInner) throw new Error(`joinAcross scalar-keys has no fetch hook`)
		const candidates = await hookInner.bind(args.push)(
			keys,
			args.destinationKey as (entry: Inner) => unknown,
			{
				maxBatches: args.limits.maxBatches,
				onBatch: () => {
					batches++
				},
			}
		)
		const rows = localJoinRows(
			outerRows,
			candidates,
			args.transferKey,
			args.destinationKey,
			args.project,
			args.join,
			args.limits
		)
		const metrics: JoinAcrossMetrics = {
			strategy: 'scalar-keys',
			outerRows: outerRows.length,
			innerRows: candidates.length,
			transferredRows: keys.length,
			transferredBytes: bytes,
			roundTrips: batches + 1,
			batches,
			outputRows: rows.length,
		}
		args.onMetrics?.(metrics)
		return { rows, strategy: 'scalar-keys', metrics }
	}
}

export async function joinAcross<Outer, Inner, Key, Result>(
	outer: JoinAcrossSource<Outer>,
	inner: JoinAcrossSource<Inner>,
	outerKey: (entry: Outer) => Key,
	innerKey: (inner: Inner) => Key,
	project: (outer: Outer, inner: Inner | null) => Result,
	options: JoinAcrossOptions = {}
): Promise<Result[]> {
	return (await joinAcrossDetailed(outer, inner, outerKey, innerKey, project, options)).rows
}
