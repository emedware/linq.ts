/**
 * Tiny runtime markers + type shapes shared by every queryable and observer.
 * Kept symbol-only so ordinary read/write bundles pay no metadata resolution
 * cost — the optional `watch` entry resolves links via `view-source`.
 */

export const VIEW_SOURCE: unique symbol = Symbol.for('linq.ts.viewSource') as never
export const VIEW_LINK: unique symbol = Symbol.for('linq.ts.viewSourceLink') as never

export type ViewSignalSource = 'local-writes' | 'provider-events' | 'host-signals' | 'manual'

export interface ViewDependency {
	/** Underlying collection / cache instance identity. */
	readonly id: object
	/** Table name for cache dependencies; empty string for collection roots. */
	readonly table: string
	readonly kind: string
	readonly sources: readonly ViewSignalSource[]
	readonly complete: boolean
	readonly reason?: string
	readonly oneShot?: boolean
}

export interface ViewSourceMeta {
	readonly dependencies: readonly ViewDependency[]
	/** Identifiable one-shot root (generator/iterator object) rejected by watch before enumeration. */
	readonly oneShot?: string
}

export interface ViewSourceSubscription {
	readonly id: object
	readonly table: string
}

/** Unresolved source link carried by queryables; resolved lazily by `view-source`. */
export interface ViewSourceLink {
	readonly [VIEW_LINK]: true
	readonly source?: unknown
	readonly extra?: readonly unknown[]
	readonly opaque?: string
}
