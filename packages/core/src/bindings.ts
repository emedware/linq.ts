// Shared explicit-bind state: names → snapshotted scalar or collection values.
// A binding maps one name to one frozen scalar or one detached scalar
// collection snapshot, cloned through every operator (last-wins merge).
// Runtime objects carry no spelling: any form (`{ k }`, `{ k: k }`,
// `{ v: k }`) binds identically under its written key.
//
// NOTE: this module is importable from the default (`index`) and `sync`
// entries, so it must stay parser-free: no `acorn` here (see `freezeLambda`).
// The lambda parsers (`parsePredicate`/`parseValue`/…) live in `./parse`
// (the `/provide` entry, provider-only) and keep their own `acorn` import.

/** Scalar binding value: number | string | boolean | null | undefined. */
export type ScalarBindValue = number | string | boolean | null | undefined

/** Collection element: finite number | string | boolean | null (no undefined). */
export type CollectionElement = number | string | boolean | null

/**
 * Binding input value: scalars plus readonly scalar arrays and readonly
 * Sets. Collections hold one non-null primitive type (empty/all-null have
 * no non-null kind); sparse arrays, undefined elements, non-finite numbers,
 * nested values, and mixed types reject at bind.
 */
export type BindValue =
	| ScalarBindValue
	| readonly CollectionElement[]
	| ReadonlySet<CollectionElement>

/** Frozen name → value map threaded as the parser scope. */
export type Bindings = Record<string, BindValue>

/** Collection receiver kind retained in snapshots. */
export type CollectionReceiverKind = 'array' | 'set'

/** Non-null element kind; `null` means empty/all-null (no non-null kind). */
export type CollectionElementKind = 'number' | 'string' | 'boolean' | null

/** Detached collection snapshot: receiver + element kind + copied contents. */
export interface CollectionSnapshot {
	receiver: CollectionReceiverKind
	elements: CollectionElement[]
	elementKind: CollectionElementKind
}

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

function isScalarValue(value: unknown): value is ScalarBindValue {
	const t = typeof value
	return (
		value === null || value === undefined || t === 'number' || t === 'string' || t === 'boolean'
	)
}

/** True when a value is a collection snapshot input (array or Set). */
function isCollectionInput(value: unknown): value is readonly unknown[] | ReadonlySet<unknown> {
	return Array.isArray(value) || value instanceof Set
}

/** Snapshot one array/Set into a detached element list with element-kind checks. */
function snapshotCollection(
	key: string,
	value: readonly unknown[] | ReadonlySet<unknown>
): CollectionSnapshot {
	const receiver: CollectionReceiverKind = Array.isArray(value) ? 'array' : 'set'
	const raw: unknown[] = [...value]
	// Sparse arrays read holes as undefined — reject before element checks.
	if (Array.isArray(value)) {
		for (let i = 0; i < (value as readonly unknown[]).length; i++) {
			if (!(i in value)) {
				throw new Error(
					`bind value for '${key}' must be a dense array of finite numbers, strings, booleans, or null (no holes), got a hole at index ${i}.`
				)
			}
		}
	}
	let elementKind: CollectionElementKind = null
	const elements: CollectionElement[] = []
	for (let i = 0; i < raw.length; i++) {
		const el = raw[i]
		if (el === null) {
			elements.push(null)
			continue
		}
		const t = typeof el
		if (t === 'number') {
			if (!Number.isFinite(el as number)) {
				throw new Error(
					`bind value for '${key}' must hold finite numbers, strings, booleans, or null; got non-finite number at index ${i}.`
				)
			}
			if (elementKind === null) elementKind = 'number'
			else if (elementKind !== 'number') {
				throw new Error(
					`bind value for '${key}' must hold one scalar type plus null; got mixed 'number' with '${elementKind}' at index ${i}.`
				)
			}
			elements.push(el as number)
			continue
		}
		if (t === 'string' || t === 'boolean') {
			const kind = t as 'string' | 'boolean'
			if (elementKind === null) elementKind = kind
			else if (elementKind !== kind) {
				throw new Error(
					`bind value for '${key}' must hold one scalar type plus null; got mixed '${kind}' with '${elementKind}' at index ${i}.`
				)
			}
			elements.push(el as string | boolean)
			continue
		}
		if (el === undefined) {
			throw new Error(
				`bind value for '${key}' must not contain undefined elements (index ${i}); use null for missing values.`
			)
		}
		const got = Array.isArray(el) ? 'array' : el instanceof Set ? 'Set' : typeof el
		throw new Error(
			`bind value for '${key}' must hold finite numbers, strings, booleans, or null; got ${got} at index ${i}.`
		)
	}
	return { receiver, elements, elementKind }
}

/** Detached runtime value for a stored binding (arrays/Sets copied per snapshot). */
function toRuntimeValue(stored: BindValue): ScalarBindValue | unknown[] | Set<unknown> {
	if (Array.isArray(stored)) return [...stored] as unknown[]
	if (stored instanceof Set) return new Set(stored) as Set<unknown>
	return stored as ScalarBindValue
}

/** True when the stored binding snapshot is a collection value. */
export function isCollectionBinding(value: BindValue): boolean {
	return Array.isArray(value) || value instanceof Set
}

/** Read the collection snapshot metadata from a stored binding value. */
export function collectionSnapshotOf(value: BindValue): CollectionSnapshot | null {
	if (!isCollectionBinding(value)) return null
	const receiver: CollectionReceiverKind = Array.isArray(value) ? 'array' : 'set'
	const raw: unknown[] = Array.isArray(value) ? (value as unknown[]) : [...(value as Set<unknown>)]
	let elementKind: CollectionElementKind = null
	for (const el of raw) {
		if (el === null) continue
		const t = typeof el
		if (t === 'number' || t === 'string' || t === 'boolean') {
			const kind = t as 'number' | 'string' | 'boolean'
			if (elementKind === null) elementKind = kind
		}
	}
	return { receiver, elements: raw as CollectionElement[], elementKind }
}

/** Detached membership list for evaluation (fresh copy per read). */
export function collectionElements(value: BindValue): CollectionElement[] {
	const snap = collectionSnapshotOf(value)
	if (snap === null) {
		throw new Error('collection membership requires a bound array or Set snapshot.')
	}
	return [...snap.elements]
}

/**
 * Validate one `bind` key: identifier-shaped; `__`-prefixed names are
 * reserved (range/let sentinels live there) EXCEPT the compiler namespace
 * `__vN` (`__v` + digits), which the `lq` compiler mints for complex
 * placeholder expressions and which is collision-free by construction.
 *
 * @param key - binding name to validate
 * @throws when the key is not identifier-shaped or uses a reserved `__` prefix
 */
export function assertBindKey(key: string): void {
	if (!IDENT_RE.test(key)) {
		throw new Error(
			`bind key '${key}' must be an identifier (letters, digits, underscore; not starting with a digit).`
		)
	}
	if (key.startsWith('__') && !/^__v\d+$/.test(key)) {
		throw new Error(
			`bind key '${key}' uses the reserved '__' prefix (range/let sentinels live there; only the lq compiler's __vN synthetics are allowed).`
		)
	}
}

/**
 * Validate a `bind` argument: plain object, valid keys, scalar or collection values.
 * Snapshot-clone each value so later mutation cannot affect the chain: arrays
 * copy by element, Sets copy by iteration; stored snapshots stay detached.
 *
 * @param values - the `bind(...)` argument
 * @returns frozen name → value map
 * @throws when the argument is not a plain object, a key is invalid, or a value is unsupported
 */
export function toBindings(values: Record<string, unknown>): Bindings {
	if (values === null || typeof values !== 'object' || Array.isArray(values)) {
		throw new Error(
			'bind(values) requires a plain object mapping names to scalar or collection values.'
		)
	}
	const out: Bindings = {}
	for (const [key, value] of Object.entries(values)) {
		assertBindKey(key)
		if (isScalarValue(value)) {
			out[key] = value
			continue
		}
		if (isCollectionInput(value)) {
			const snap = snapshotCollection(key, value)
			out[key] = (snap.receiver === 'array'
				? [...snap.elements]
				: new Set(snap.elements)) as unknown as BindValue
			continue
		}
		if (value instanceof Date) {
			throw new Error(
				`bind value for '${key}' must be a scalar (number | string | boolean | null | undefined) or an array/Set of finite numbers, strings, booleans, or null; got Date.`
			)
		}
		if (typeof value === 'function') {
			throw new Error(
				`bind value for '${key}' must be a scalar (number | string | boolean | null | undefined) or an array/Set of finite numbers, strings, booleans, or null; got function.`
			)
		}
		if (value !== null && typeof value === 'object') {
			const got =
				value instanceof Map
					? 'Map'
					: (value as { constructor?: { name?: string } }).constructor?.name &&
							(value as { constructor: { name: string } }).constructor.name !== 'Object'
						? (value as { constructor: { name: string } }).constructor.name
						: 'object'
			throw new Error(
				`bind value for '${key}' must be a scalar (number | string | boolean | null | undefined) or an array/Set of finite numbers, strings, booleans, or null; got ${got}.`
			)
		}
		const got = typeof value
		throw new Error(
			`bind value for '${key}' must be a scalar (number | string | boolean | null | undefined) or an array/Set of finite numbers, strings, booleans, or null; got ${got}.`
		)
	}
	return out
}

/**
 * Merge two frozen binding maps: last-wins on collision (re-binding
 * overwrites), both inputs untouched.
 */
export function mergeBindings(prev: Bindings, next: Bindings): Bindings {
	return { ...prev, ...next }
}

/**
 * Freeze one row-lambda against a snapshot: re-evaluate its source with the
 * bound names as parameters, so free references observe the frozen values.
 * JS scoping does the work — no parser needed:
 *
 * - evaluator params shadow free refs (`(k) => k.a` with `{k: 999}` keeps
 *   the param; inner `let k` keeps its meaning);
 * - non-computed member props (`u.k`) and object keys (`{ k: 1 }`) are
 *   never bare refs, so they pass through untouched;
 * - unbound names resolve at the evaluator's scope (like any `new Function`
 *   rebuild: ambient closures are NOT captured — an unbound free identifier
 *   throws `ReferenceError`, matching knex's free-identifier diagnostic).
 *
 * Operators stash binds at composition and freeze there, so
 * `let k = 1; q.bind({ k }); k = 2` rows still reflect `k = 1` on
 * mem/sync/IDB/sheets exactly like knex parameters.
 */
export function freezeLambda<T extends (...args: never[]) => unknown>(
	lambda: T,
	bindings: Bindings
): T {
	const names = Object.keys(bindings)
	if (names.length === 0) return lambda
	const src = Function.prototype.toString.call(lambda)
	const vals = names.map((n) => {
		const stored = (bindings as Record<string, BindValue>)[n]
		if (stored !== null && typeof stored === 'object') {
			return toRuntimeValue(stored)
		}
		return stored as ScalarBindValue
	})
	try {
		// Compile the factory once. Each invocation creates a closure over its
		// own values without parsing the callback source again for every row.
		// JavaScript scoping preserves parameters, local names, and member keys.
		const evaluator = new Function(...names, `return (${src})`) as (...args: unknown[]) => T
		const frozen = evaluator(...vals)
		if (typeof frozen !== 'function') {
			throw new Error('evaluated source is not a function')
		}
		// Collection callbacks receive a fresh detached value on every call.
		// A native callback may mutate it; that must not alter later rows or runs.
		if (vals.some((value) => Array.isArray(value) || value instanceof Set)) {
			return function (this: unknown, ...args: never[]) {
				const invocation = evaluator(...vals.map((value) => toRuntimeValue(value as BindValue)))
				return invocation.apply(this, args)
			} as T
		}
		return frozen
	} catch (e) {
		throw new Error(
			`bind could not freeze this callback (bound: ${names.join(', ')}): ${(e as Error).message}`
		)
	}
}

/**
 * Freeze one stored row-callback against a snapshot when it carries a single
 * row lambda; pair callbacks and non-function payloads pass through
 * untouched. Operators call this at composition so the frozen value survives
 * later mutation of the outer variable.
 */
export function withBind<T>(run: (row: never) => T, bindings: Bindings): (row: never) => T {
	if (Object.keys(bindings).length === 0) return run
	return freezeLambda(run as (...args: never[]) => unknown, bindings) as (row: never) => T
}
