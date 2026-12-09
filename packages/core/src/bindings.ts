import { parse } from 'acorn'

// Shared explicit-bind state: names → snapshotted scalar values.
// A binding maps one name to one frozen scalar, cloned through every
// operator (last-wins merge). Runtime objects carry no spelling: any form
// (`{ k }`, `{ k: k }`, `{ v: k }`) binds identically under its written key.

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
 * Freeze one row-lambda against a snapshot: rewrite bare bound identifiers
 * to frozen literals in the lambda source, then rebuild an equivalent
 * function. Lambda parameters shadow bind keys (a locally-declared param
 * or let/const of the same name keeps its meaning); only free references to
 * bound names are replaced. Operators stash binds at composition and freeze
 * there, so `let k = 1; q.bind({ k }); k = 2` rows still reflect `k = 1` on
 * mem/sync/IDB/sheets exactly like knex parameters.
 */
export function freezeLambda<T extends (...args: never[]) => unknown>(
	lambda: T,
	bindings: Bindings
): T {
	const names = Object.keys(bindings)
	if (names.length === 0) return lambda
	const src = Function.prototype.toString.call(lambda)
	let rewritten: string
	try {
		rewritten = rewriteLambdaSource(src, bindings)
	} catch (e) {
		throw new Error(
			`bind could not freeze this callback (bound: ${names.join(', ')}): ${(e as Error).message}`
		)
	}
	if (rewritten === src) return lambda
	try {
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		return new Function(`return (${rewritten});`)() as T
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
/**
 * Rewrite a one-parameter lambda source, replacing free references to bound
 * names with their frozen JSON literals. Scope-aware: function params of the
 * same name (arrow, function, nested) and locally-declared bindings
 * (let/const/var, catch params, inner function/class names) shadow the bind
 * key in their scope, mirroring JS scoping — only genuinely free references
 * are frozen. Non-computed member properties (`u.k`) and non-computed object
 * keys (`{ k: 1 }`) are never identifiers to replace.
 */
function rewriteLambdaSource(source: string, bindings: Bindings): string {
	const names = new Set(Object.keys(bindings))
	let hit = false
	for (const name of names) {
		const re = new RegExp(`(?:^|[^A-Za-z0-9_$])${name}(?:[^A-Za-z0-9_$]|$)`)
		if (re.test(source)) {
			hit = true
			break
		}
	}
	if (!hit) return source
	type Edit = { start: number; end: number; text: string }
	const edits: Edit[] = []
	const scopes: Set<string>[] = []
	const declareName = (name: string): void => {
		scopes[scopes.length - 1]?.add(name)
	}
	const isShadowed = (name: string): boolean => {
		for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i].has(name)) return true
		return false
	}
	const declarePattern = (node: unknown): void => {
		if (node === null || typeof node !== 'object') return
		const n = node as Record<string, unknown>
		if (n.type === 'Identifier') {
			declareName(n.name as string)
			return
		}
		for (const v of Object.values(n)) {
			if (Array.isArray(v)) for (const x of v) declarePattern(x)
			else if (v !== null && typeof v === 'object') declarePattern(v)
		}
	}
	// Acorn is a direct dependency of core; static import keeps ESM/CJS identical.
	const wrapped = `(${source})`
	const ast = parse(wrapped, { ecmaVersion: 2020 })
	const expr = (ast.body[0] as { expression: unknown }).expression
	type WalkParent = Record<string, unknown> | null
	const walk = (node: unknown, parent: WalkParent): void => {
		if (node === null || typeof node !== 'object') return
		const n = node as Record<string, unknown> & { type?: string; start?: number; end?: number }
		const createsScope =
			n.type === 'ArrowFunctionExpression' ||
			n.type === 'FunctionExpression' ||
			n.type === 'FunctionDeclaration' ||
			n.type === 'BlockStatement'
		if (createsScope) scopes.push(new Set())
		if (
			n.type === 'ArrowFunctionExpression' ||
			n.type === 'FunctionExpression' ||
			n.type === 'FunctionDeclaration'
		) {
			for (const p of (n.params as unknown[]) ?? []) declarePattern(p)
		}
		if (n.type === 'VariableDeclarator') declarePattern(n.id)
		if (n.type === 'CatchClause' && n.param) declarePattern(n.param)
		if (
			(n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') &&
			n.id !== null &&
			typeof n.id === 'object'
		) {
			declareName((((n.id as Record<string, unknown>).name as string) ?? '') as string)
		}
		if (n.type === 'Identifier' && typeof n.name === 'string' && names.has(n.name)) {
			const p = parent
			const isMemberProp =
				p !== null &&
				p.type === 'MemberExpression' &&
				(p.property as unknown) === node &&
				(p.computed as unknown) !== true
			const isObjKey =
				p !== null &&
				p.type === 'Property' &&
				(p.key as unknown) === node &&
				(p.computed as unknown) !== true
			if (!isMemberProp && !isObjKey && !isShadowed(n.name)) {
				const value = bindings[n.name]
				const literal = value === undefined ? 'undefined' : JSON.stringify(value)
				edits.push({
					start: (n.start as number) - 1,
					end: (n.end as number) - 1,
					text: `(${literal ?? 'null'})`,
				})
			}
		}
		for (const v of Object.values(n)) {
			if (Array.isArray(v)) for (const x of v) walk(x, n as WalkParent)
			else if (v !== null && typeof v === 'object') walk(v, n as WalkParent)
		}
		if (createsScope) scopes.pop()
	}
	walk(expr, null)
	if (edits.length === 0) return source
	edits.sort((a, b) => b.start - a.start)
	let out = source
	for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end)
	return out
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
