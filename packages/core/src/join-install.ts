// Internal resolver composition (NOT a package entry — no subpath export).
//
// `join-install.ts` composes the real cross-source resolver (runner +
// policy merge + deferred join) and installs it behind the module-level
// seam. Imported for its side effect by `@linq.ts/core/join-across` (the
// public entry, which exposes ONLY `configureJoinAcross`) and directly by
// tests that need `reinstallJoinAcrossResolver()` after a seam reset.
// Never imported from the `index`/`provide` barrels: this module pulls the
// `join-across.ts` runner, so it must stay out of the default bundle.
import { DeferredCrossJoin } from './cross-join'
import { joinAcrossDetailed } from './join-across'
import { type CrossSourceJoinRequest, installJoinAcrossResolver } from './join-seam'
import type { JoinAcrossOptions } from './join-spec'
import { mergeJoinAcrossPolicy, normalizeJoinMode } from './join-spec'
import type { Queryable } from './query'

function installResolver(): boolean {
	return installJoinAcrossResolver(
		<Outer, Inner, Key, Result>(
			request: CrossSourceJoinRequest<Outer, Inner, Key, Result>
		): Queryable<Result> => {
			const storePolicy = request.storePolicies.map((s) => s.policy).find((p) => p !== undefined)
			const { mode, request: perJoin } = normalizeJoinMode(request.modeOrOptions)
			const merged = mergeJoinAcrossPolicy(storePolicy, perJoin)
			const run = async (): Promise<Result[]> => {
				const options: JoinAcrossOptions = {
					mode,
					match: perJoin?.match,
					allowTransfer: merged.allowTransfer,
					strategy: merged.strategy,
					limits: merged.limits,
					knownOuterSize: perJoin?.knownOuterSize,
					knownInnerSize: perJoin?.knownInnerSize,
					estimatedOuterSize: perJoin?.estimatedOuterSize,
					estimatedInnerSize: perJoin?.estimatedInnerSize,
					estimatedFanout: perJoin?.estimatedFanout,
					onMetrics: merged.onMetrics,
				}
				const detailed = await joinAcrossDetailed(
					request.outer as unknown as never,
					request.innerSource as unknown as never,
					request.outerKey as unknown as (entry: never) => never,
					request.innerKey as unknown as (entry: never) => never,
					request.project as unknown as (outer: never, inner: never | null) => never,
					options
				)
				return detailed.rows as Result[]
			}
			const owner = request.storePolicies[0]?.owner
			return new DeferredCrossJoin<Result>(run, owner) as unknown as Queryable<Result>
		}
	)
}

/** Re-install the resolver after `resetJoinAcrossResolver()` (entry + tests). */
export function reinstallJoinAcrossResolver(): boolean {
	return installResolver()
}

// Install on side-effect import: pulling in `@linq.ts/core/join-across`
// once enables transparent cross-source joins.
void reinstallJoinAcrossResolver()
