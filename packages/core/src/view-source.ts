/**
 * Lightweight view-source metadata + signal registry shared by memory queries,
 * cached tables and the optional watch entry. Kept free of comparison/watch
 * code so ordinary read bundles only pay for the metadata symbol and registry.
 */

export const VIEW_SOURCE: unique symbol = Symbol.for('linq.ts.viewSource') as never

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

type Listener = () => void
const registry = new WeakMap<object, Map<string, Set<Listener>>>()

/** Subscribe to published signals for one underlying collection/cache + table. */
export function subscribeViewSource(id: object, table: string, listener: Listener): () => void {
	let byTable = registry.get(id)
	if (!byTable) {
		byTable = new Map()
		registry.set(id, byTable)
	}
	let set = byTable.get(table)
	if (!set) {
		set = new Set()
		byTable.set(table, set)
	}
	set.add(listener)
	return () => {
		const current = registry.get(id)?.get(table)
		if (!current) return
		current.delete(listener)
		if (current.size === 0) byTable?.delete(table)
	}
}

/** Publish one committed change for an underlying collection/cache + table. */
export function publishViewSource(id: object, table = ''): void {
	const set = registry.get(id)?.get(table)
	if (!set || set.size === 0) return
	for (const listener of [...set]) {
		try {
			listener()
		} catch {
			/* source notifications must not break the writer */
		}
	}
}

/** True for identifiable one-shot iterator/generator objects without invoking `Symbol.iterator`. */
export function isOneShotIterable(value: unknown): boolean {
	if (value == null || typeof value !== 'object') return false
	const candidate = value as {
		next?: unknown
		[Symbol.toStringTag]?: unknown
		[Symbol.iterator]?: unknown
	}
	if (typeof candidate.next !== 'function') return false
	const rawTag = candidate[Symbol.toStringTag]
	const tag = typeof rawTag === 'string' ? rawTag : ''
	if (tag.includes('Iterator') || tag.includes('Generator')) return true
	// Fall back to checking for an iterator method on iterator-shaped objects.
	return typeof candidate[Symbol.iterator] === 'function'
}

export function memoryViewDependency(collection: object): ViewDependency {
	const isSet = collection instanceof Set
	return {
		id: collection,
		table: '',
		kind: isSet ? 'set' : 'array',
		sources: ['local-writes'],
		complete: true,
	}
}

export function cacheViewDependency(cache: object, table: string): ViewDependency {
	return {
		id: cache,
		table,
		kind: 'cache',
		sources: ['local-writes', 'provider-events'],
		complete: true,
	}
}

export function opaqueViewDependency(source: unknown, reason = 'opaque input'): ViewDependency {
	const id =
		source != null && (typeof source === 'object' || typeof source === 'function')
			? (source as object)
			: opaqueId
	return { id, table: '', kind: 'opaque', sources: [], complete: false, reason }
}
function oneShotViewDependency(source: unknown): ViewDependency {
	return { ...opaqueViewDependency(source, 'one-shot iterator root'), oneShot: true }
}
const opaqueId: object = Object.freeze({})

/** Read optional source metadata from a queryable/table/wrapper without enumerating it. */
export function viewSourceOf(value: unknown): ViewSourceMeta | undefined {
	if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return undefined
	try {
		const raw = (value as Record<PropertyKey, unknown>)[VIEW_SOURCE]
		const meta =
			typeof raw === 'function' ? (raw as (this: unknown) => ViewSourceMeta).call(value) : raw
		if (
			meta != null &&
			typeof meta === 'object' &&
			Array.isArray((meta as ViewSourceMeta).dependencies)
		)
			return meta as ViewSourceMeta
	} catch {
		return undefined
	}
	return undefined
}

/** Dependencies for an explicit operand (queryable, array, Set, or opaque iterable). */
export function viewDependenciesOf(value: unknown): ViewDependency[] {
	const meta = viewSourceOf(value)
	if (meta) return [...meta.dependencies]
	if (Array.isArray(value) || value instanceof Set) return [memoryViewDependency(value)]
	if (isOneShotIterable(value)) return [oneShotViewDependency(value)]
	return [opaqueViewDependency(value)]
}

/** Union dependencies preserving first-seen order; deduplicated by identity + table. */
export function mergeViewDependencies(
	...lists: readonly (readonly ViewDependency[])[]
): ViewDependency[] {
	const out: ViewDependency[] = []
	const seen = new Set<string>()
	for (const list of lists) {
		for (const dep of list) {
			const key = `${dep.table}\u0000${identityId(dep.id)}`
			if (seen.has(key)) continue
			seen.add(key)
			out.push(dep)
		}
	}
	return out
}
const ids = new WeakMap<object, number>()
let nextId = 1
function identityId(obj: object): number {
	let id = ids.get(obj)
	if (id === undefined) {
		id = nextId++
		ids.set(obj, id)
	}
	return id
}

/** Derive metadata for a memory root iterable without enumerating it. */
export function rootViewSource(root: unknown): ViewSourceMeta {
	if (Array.isArray(root) || root instanceof Set) {
		return { dependencies: [memoryViewDependency(root)] }
	}
	if (isOneShotIterable(root)) {
		return {
			dependencies: [oneShotViewDependency(root)],
			oneShot:
				'watch() requires a repeatable source; recreate the query/product instead of passing a one-shot generator',
		}
	}
	const meta = viewSourceOf(root)
	if (meta) return meta
	return { dependencies: [opaqueViewDependency(root)] }
}
