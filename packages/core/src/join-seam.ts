// Module-level cross-source join resolver seam (transparent-join-across 1.1).
//
// `join()` across execution contexts dispatches here. The default stub throws
// a "no join-across configured" error naming the opt-in subpath import before
// any SQL executes; `installJoinAcrossResolver()` (called by the join-across
// entry on import, narrow-plugin precedent) swaps in the real runner exactly once.
//
// Type-only spec types (see `./join-spec`) keep this module runner-free:
// importing `join-spec` values here would drag key probes + strategy
// selection into the default bundle, so `CrossSourceJoinRequest` names
// the per-join box via `import('./join-spec')` (type position, erased).
import type { Queryable } from './query'

export const JOIN_ACROSS_ENTRY = '@linq.ts/core/join-across'

/** Policy box the per-join `crossSource` parameter supplies (structural). */
export interface CrossSourcePolicyBox {
	strategy?: 'auto' | 'local' | 'scalar-keys' | 'inline'
	allowTransfer?: boolean
	limits?: {
		maxOuterRows?: number
		maxInnerRows?: number
		maxTransferredRows?: number
		maxTransferredBytes?: number
		maxBatches?: number
		maxIntermediateRows?: number
		maxRows?: number
	}
	onMetrics?: (metrics: {
		strategy: 'local' | 'scalar-keys' | 'inline'
		outerRows: number
		innerRows: number
		transferredRows: number
		transferredBytes: number
		roundTrips: number
		batches: number
		outputRows: number
	}) => void
}

/** Arguments captured for one cross-context `join()` pair. */
export interface CrossSourceJoinRequest<Outer, Inner, Key, Result> {
	outer: unknown
	innerSource: unknown
	outerKey: (entry: Outer) => Key
	innerKey: (entry: Inner) => Key
	project: (outer: Outer, inner: Inner | null) => Result
	/** Normalized 5th argument: bare kind or full options box. */
	modeOrOptions: import('./join-spec').JoinMode | undefined
	/** Store-layer policies, outer first — composer supplies owner tokens. */
	storePolicies: { owner: object; policy: import('./join-spec').JoinAcrossPolicy | undefined }[]
}

export type CrossSourceResolver = <Outer, Inner, Key, Result>(
	request: CrossSourceJoinRequest<Outer, Inner, Key, Result>
) => Queryable<Result>

function stubResolver<Outer, Inner, Key, Result>(
	request: CrossSourceJoinRequest<Outer, Inner, Key, Result>
): Queryable<Result> {
	void request
	throw new Error(
		`join() across execution contexts needs the join-across runner: add \`import '${JOIN_ACROSS_ENTRY}'\` once ` +
			`(any file in the app) to enable cross-source joins, or materialize one side with toArray() first.`
	)
}

let resolver: CrossSourceResolver = stubResolver
let installed = false

/** Probe whether the real runner is installed (tests only — not exported from any entry). */
export function isJoinAcrossResolverInstalled(): boolean {
	return installed
}

/** Install the real runner. Idempotent — re-imports are a no-op. Returns prior state. */
export function installJoinAcrossResolver(next: CrossSourceResolver): boolean {
	if (installed) return false
	resolver = next
	installed = true
	return true
}

/** Test hook: restore the stub. Only reachable via relative `src/` imports. */
export function resetJoinAcrossResolver(): void {
	resolver = stubResolver
	installed = false
}

/** Cross-context dispatch used by every `join()` implementation. */
export function resolveCrossSourceJoin<Outer, Inner, Key, Result>(
	request: CrossSourceJoinRequest<Outer, Inner, Key, Result>
): Queryable<Result> {
	return resolver(request)
}
