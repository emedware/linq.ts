// Shared explicit-bind state: names → snapshotted scalar values.
// A binding maps one name to one frozen scalar, cloned through every
// operator (last-wins merge). Runtime objects carry no spelling: any form
// (`{ k }`, `{ k: k }`, `{ v: k }`) binds identically under its written key.
//
// NOTE: this module is importable from the default (`index`) and `sync`
// entries, so it must stay parser-free: no `acorn` here (see `freezeLambda`).
// The lambda parsers (`parsePredicate`/`parseValue`/…) live in `./parse`
// (the `/provide` entry, provider-only) and keep their own `acorn` import.

/** Scalar binding value: number | string | boolean | null | undefined. */
export type BindValue = number | string | boolean | null | undefined

/** Frozen name → value map threaded as the parser scope. */
export type Bindings = Record<string, BindValue>

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

function isScalarValue(value: unknown): value is BindValue {
	const t = typeof value
	return (
		value === null || value === undefined || t === 'number' || t === 'string' || t === 'boolean'
	)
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
 * Validate a `bind` argument: plain object, valid keys, scalar-only values.
 * Snapshot-clone each value so later mutation cannot affect the chain.
 *
 * @param values - the `bind(...)` argument
 * @returns frozen name → value map
 * @throws when the argument is not a plain object, a key is invalid, or a value is non-scalar
 */
export function toBindings(values: Record<string, unknown>): Bindings {
	if (values === null || typeof values !== 'object' || Array.isArray(values)) {
		throw new Error('bind(values) requires a plain object mapping names to scalar values.')
	}
	const out: Bindings = {}
	for (const [key, value] of Object.entries(values)) {
		assertBindKey(key)
		if (!isScalarValue(value)) {
			const got = Array.isArray(value) ? 'array' : typeof value
			throw new Error(
				`bind value for '${key}' must be a scalar (number | string | boolean | null | undefined), got ${got}.`
			)
		}
		out[key] = value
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
	const vals = names.map((n) => bindings[n])
	try {
		// Bound names become evaluator params holding the frozen values;
		// `eval` re-compiles the lambda source in that scope, so JS scoping
		// (params, inner lets, member props) behaves identically to the
		// original closure — only free refs to bound names observe new values.
		//
		// The trailing `__src` param carries the lambda source: fixed name,
		// reserved from bind keys (`__`-prefixed keys reject in `assertBindKey`
		// except the `__vN` compiler synthetics, which are equally safe —
		// they can never collide with this exact name).
		//
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		const evaluator = new Function(...names, '__src', 'return eval("(" + __src + ")")') as (
			...args: unknown[]
		) => T
		const frozen = evaluator(...vals, src)
		if (typeof frozen !== 'function') {
			throw new Error('evaluated source is not a function')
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
