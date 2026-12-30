/**
 * View-source metadata resolution shared by the optional watch entry and
 * providers. Queryables carry only raw links/symbols from `view-link`; this
 * module resolves them on demand and owns the public metadata constructors.
 */
import {
	VIEW_LINK,
	VIEW_SOURCE,
	type ViewDependency,
	type ViewSourceLink,
	type ViewSourceMeta,
} from './view-link'

export type {
	ViewDependency,
	ViewSignalSource,
	ViewSourceLink,
	ViewSourceMeta,
	ViewSourceSubscription,
} from './view-link'
export { VIEW_SOURCE } from './view-link'
export { publishViewSource, subscribeViewSource } from './view-registry'

const ONE_SHOT_MESSAGE =
	'watch() requires a repeatable source; recreate the query/product instead of passing a one-shot generator'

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

function isFinalMeta(value: unknown): value is ViewSourceMeta {
	return (
		value != null &&
		typeof value === 'object' &&
		Array.isArray((value as ViewSourceMeta).dependencies)
	)
}

function isSourceLink(value: unknown): value is ViewSourceLink {
	return value != null && typeof value === 'object' && (value as ViewSourceLink)[VIEW_LINK] === true
}

function finishViewMeta(deps: ViewDependency[]): ViewSourceMeta {
	const dependencies = mergeViewDependencies(deps)
	return dependencies.some((dep) => dep.oneShot)
		? { dependencies, oneShot: ONE_SHOT_MESSAGE }
		: { dependencies }
}

function sourceDependencies(value: unknown, seen: Set<object>): ViewDependency[] {
	const meta = resolveViewMeta(value, seen)
	if (meta) return [...meta.dependencies]
	if (Array.isArray(value) || value instanceof Set) return [memoryViewDependency(value)]
	if (isOneShotIterable(value)) return [oneShotViewDependency(value)]
	return [opaqueViewDependency(value)]
}

function linkMeta(link: ViewSourceLink, seen: Set<object>): ViewSourceMeta {
	const deps: ViewDependency[] = []
	if (link.source !== undefined) deps.push(...sourceDependencies(link.source, seen))
	if (link.extra) {
		for (const item of link.extra) deps.push(...sourceDependencies(item, seen))
	}
	if (link.opaque) deps.push(opaqueViewDependency(null, link.opaque))
	return finishViewMeta(deps)
}

function resolveViewMeta(value: unknown, seen: Set<object>): ViewSourceMeta | undefined {
	if (isFinalMeta(value)) return value
	if (isSourceLink(value)) return linkMeta(value, seen)
	if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return undefined
	if (seen.has(value)) return undefined
	seen.add(value)
	try {
		let raw: unknown
		try {
			raw = (value as Record<PropertyKey, unknown>)[VIEW_SOURCE]
		} catch {
			return undefined
		}
		if (raw === undefined) return undefined
		const meta = typeof raw === 'function' ? (raw as (this: unknown) => unknown).call(value) : raw
		if (meta === undefined) return undefined
		if (isFinalMeta(meta)) return meta
		if (isSourceLink(meta)) return linkMeta(meta, seen)
		return finishViewMeta(sourceDependencies(meta, seen))
	} finally {
		seen.delete(value)
	}
}

/** Read optional source metadata from a queryable/table/wrapper without enumerating it. */
export function viewSourceOf(value: unknown): ViewSourceMeta | undefined {
	return resolveViewMeta(value, new Set())
}

/** Dependencies for an explicit operand (queryable, array, Set, or opaque iterable). */
export function viewDependenciesOf(value: unknown): ViewDependency[] {
	return sourceDependencies(value, new Set())
}

/** Derive metadata for a memory root iterable without enumerating it. */
export function rootViewSource(root: unknown): ViewSourceMeta {
	if (Array.isArray(root) || root instanceof Set) {
		return { dependencies: [memoryViewDependency(root)] }
	}
	if (isOneShotIterable(root)) {
		return {
			dependencies: [oneShotViewDependency(root)],
			oneShot: ONE_SHOT_MESSAGE,
		}
	}
	const meta = viewSourceOf(root)
	if (meta) return meta
	return { dependencies: [opaqueViewDependency(root)] }
}
