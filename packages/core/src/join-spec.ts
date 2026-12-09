// Runner-free cross-source join spec: execution-agnostic shapes, key probes,
// capability probes, strategy selection and policy plumbing.
//
// This module has NO runtime imports (pure TypeScript): the default bundle
// (`index`/`provide` barrels), every provider `join()` signature, the Knex
// pushdown entry and the core join-across entry can all value-import it
// without pulling the `join-across.ts` runner (bounded reads, local matching,
// budget enforcement, metrics) into the default bundle. The runner imports
// this module — never the reverse.
import type { JoinKind, Queryable, SyncQueryable } from './query'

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

export interface JoinAcrossOptions<Outer = never, Inner = never> {
	mode?: JoinKind
	match?: (outer: Outer, inner: Inner) => boolean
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

/**
 * The 5th `join()` argument: a bare `'inner' | 'left'` kind for the common
 * case, or a full `JoinAcrossOptions` box carrying `mode` plus the
 * request-only fields (`match`, sizes, transfer, strategy, limits, metrics).
 * `mode` defaults to `'inner'` when the box omits it.
 */
export type JoinMode = JoinKind | JoinAcrossOptions

/**
 * Normalize the 5th `join()` argument into a `{ mode, request }` pair:
 * a bare kind string selects the mode with no cross-source overrides;
 * an options box carries `mode` plus the per-join request fields.
 */
export function normalizeJoinMode(modeOrOptions?: JoinMode): {
	mode: JoinKind
	request: JoinAcrossRequest | undefined
} {
	if (modeOrOptions === undefined || modeOrOptions === 'inner' || modeOrOptions === 'left') {
		return { mode: modeOrOptions ?? 'inner', request: undefined }
	}
	const { mode, ...request } = modeOrOptions
	return { mode: mode ?? 'inner', request }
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

/** Policy knobs allowed at global + store scope (no sizes — per-join only). */
export interface JoinAcrossPolicy {
	strategy?: JoinAcrossStrategyKind
	allowTransfer?: boolean
	limits?: JoinAcrossLimits
	onMetrics?: (metrics: JoinAcrossMetrics) => void
}

/**
 * Per-join request: policy knobs plus request-only fields. `mode` stays on
 * the positional `join()` parameter for backward compatibility — this box
 * carries `match` and cardinality hints instead.
 */
export interface JoinAcrossRequest<Outer = never, Inner = never> extends JoinAcrossPolicy {
	match?: (outer: Outer, inner: Inner) => boolean
	knownOuterSize?: number
	knownInnerSize?: number
	estimatedOuterSize?: number
	estimatedInnerSize?: number
	estimatedFanout?: number
}

/** Resolved policy after merging global -> store -> per-join layers. */
export interface ResolvedJoinAcrossPolicy {
	strategy: JoinAcrossStrategyKind
	allowTransfer: boolean
	limits: JoinAcrossLimits | undefined
	onMetrics: ((metrics: JoinAcrossMetrics) => void) | undefined
}

/** Global defaults: transfer off, strategy auto, budgets from the runner. */
export const defaultJoinAcrossPolicy: ResolvedJoinAcrossPolicy = {
	strategy: 'auto',
	allowTransfer: false,
	limits: undefined,
	onMetrics: undefined,
}

let globalJoinAcrossPolicy: ResolvedJoinAcrossPolicy = { ...defaultJoinAcrossPolicy }

/** Read the current global join-across policy. */
export function getGlobalJoinAcrossPolicy(): ResolvedJoinAcrossPolicy {
	return { ...globalJoinAcrossPolicy }
}

/**
 * Set global join-across policy. Only `JoinAcrossPolicy` fields are accepted —
 * sizes are request-only and rejected by the type checker.
 */
export function configureJoinAcross(policy: JoinAcrossPolicy): void {
	globalJoinAcrossPolicy = {
		strategy: policy.strategy ?? 'auto',
		allowTransfer: policy.allowTransfer ?? false,
		limits: policy.limits,
		onMetrics: policy.onMetrics,
	}
}

/** Reset global policy to defaults (tests). */
export function resetGlobalJoinAcrossPolicy(): void {
	globalJoinAcrossPolicy = { ...defaultJoinAcrossPolicy }
}

/**
 * Merge global -> store -> per-join precedence. Per-join wins over store,
 * store wins over global; undefined fields fall through each layer.
 */
export function mergeJoinAcrossPolicy(
	storePolicy: JoinAcrossPolicy | undefined,
	request: JoinAcrossRequest | undefined
): ResolvedJoinAcrossPolicy {
	const global = getGlobalJoinAcrossPolicy()
	return {
		strategy: request?.strategy ?? storePolicy?.strategy ?? global.strategy,
		allowTransfer: request?.allowTransfer ?? storePolicy?.allowTransfer ?? global.allowTransfer,
		limits: request?.limits ?? storePolicy?.limits ?? global.limits,
		onMetrics: request?.onMetrics ?? storePolicy?.onMetrics ?? global.onMetrics,
	}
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
export interface JoinAcrossInlineSpec<Row = Record<string, unknown>, Outer = never, Inner = never> {
	/** Transfer-side rows read within transfer budgets (candidate filter domain). */
	rows: Row[]
	/** Raw key selectors over transfer (`innerKey`) and destination rows. */
	transferKey: (entry: never) => unknown
	destinationKey: (entry: never) => unknown
	/** Optional raw two-arg match `(outer, inner) => boolean`; additive when translatable. */
	match?: (outer: Outer, inner: Inner) => boolean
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
