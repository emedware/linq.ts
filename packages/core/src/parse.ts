import { type Expression, type Literal, parse } from 'acorn'
import type { Bindings, BindValue } from './bindings'
import { collectionSnapshotOf } from './bindings'
import {
	type AnalyzedObject,
	DbAtom,
	DbCollection,
	DbObject,
	type DbValue,
	DbVariable,
} from './lx-types'
import { parseExpression, toDbValue } from './nodes'
import type { SyncQueryable } from './query'

/**
 * Compile an object-literal selector to its IR: `parseObject(u => ({ a: u.age }))`.
 *
 * Accepts arrow and `function` forms. Only own enumerable `Property` entries are
 * kept — spread elements and methods are skipped (unsupported in SQL projections).
 *
 * @param selector - `(entry) => ({ … })` object-literal lambda
 * @returns `DbObject` IR with one `DbValue` per property
 * @throws when the source is not a function, or the body is not an object literal
 * @example
 * ```ts
 * parseObject((u: User) => ({ name: u.name })) // DbObject { name: DbVariable }
 * ```
 */
export function parseObject<Entry, Output>(
	selector: (entry: Entry) => Output,
	bindings: Bindings = {}
): DbObject<Output> {
	const source = selector.toString()
	const ast = parse(source, { ecmaVersion: 2020 })

	// Find the function body, supporting both arrow and regular functions
	let functionNode = ast.body[0] as any
	while (functionNode.type === 'ExpressionStatement') {
		functionNode = functionNode.expression
	}
	if (
		functionNode.type !== 'FunctionDeclaration' &&
		functionNode.type !== 'ArrowFunctionExpression'
	) {
		throw new Error('Expected a function or arrow function')
	}

	// Extract the actual expression from the function body
	const expr = functionNode.body
	const properties: Record<string, DbValue> = {}

	for (const prop of expr.properties) {
		if (prop.type === 'Property') {
			const key =
				prop.key.type === 'Identifier' ? prop.key.name : String((prop.key as Literal).value)
			const value = toDbValue(
				parseExpression(prop.value as Expression, withBindingsScope({}, bindings)),
				{}
			)
			properties[key] = value
		}
		// Skip spread elements and method definitions as they're not supported in our object literals
	}

	return new DbObject<Output>(properties as AnalyzedObject<Output>)
}

/**
 * Compile a boolean predicate to its IR: `parsePredicate(u => u.age > 21)`.
 *
 * Accepts arrow and `function` forms, expression and block bodies (block bodies use
 * the first `return` / expression statement). Closures over free identifiers are
 * rejected — only lambda-parameter properties compile (inline values as literals).
 *
 * @param predicate - `(entry) => boolean` lambda
 * @returns `DbValue` IR for the predicate
 * @throws when the source is not a function, or references unsupported syntax
 */
export function parsePredicate<Entry>(
	predicate: (entry: Entry) => boolean,
	bindings: Bindings = {}
): DbValue {
	const source = predicate.toString()
	const ast = parse(source, { ecmaVersion: 2020 })

	// Find the function body, supporting both arrow and regular functions
	let functionNode = ast.body[0] as any
	while (functionNode.type === 'ExpressionStatement') {
		functionNode = functionNode.expression
	}
	if (
		functionNode.type !== 'FunctionDeclaration' &&
		functionNode.type !== 'ArrowFunctionExpression'
	) {
		throw new Error('Expected a function or arrow function')
	}

	// Extract the actual expression from the function body
	const body = functionNode.body
	if (body.type === 'BlockStatement') {
		// For block statements, get the first statement
		const statement = body.body[0]
		if (statement.type === 'ExpressionStatement') {
			return toDbValue(parseExpression(statement.expression, withBindingsScope({}, bindings)), {})
		}
		throw new Error('Expected an expression statement in the function body')
	}

	// For arrow functions with implicit return, the body is already the expression
	return toDbValue(parseExpression(body, withBindingsScope({}, bindings)), {})
}

/**
 * Which join side a key selector is scoped to: `'outer'` compiles `u.dept` to
 * `__outer.dept`, `'inner'` to `__inner.dept`, so the engine can qualify each side
 * with its table alias. Unscoped (`undefined`) behavior is unchanged.
 */
export type ParseScope = 'outer' | 'inner'

function scopeSentinel(scope: ParseScope): DbVariable {
	return new DbVariable(scope === 'outer' ? '__outer' : '__inner', {})
}

/**
 * Merge a bindings snapshot into a parser variable map. Lambda params and
 * sentinels already in `base` win (params shadow bind keys); every bound name
 * becomes a `DbAtom` literal or `DbCollection` snapshot so bound identifiers
 * lower exactly like inlined literals (scalars) or membership receivers
 * (collections) on every engine.
 */
export function withBindingsScope(
	base: Record<string, DbValue>,
	bindings: Bindings = {}
): Record<string, DbValue> {
	const out: Record<string, DbValue> = { ...base }
	for (const [name, value] of Object.entries(bindings)) {
		if (name in out) continue
		if (value !== null && typeof value === 'object') {
			const snap = collectionSnapshotOf(value as BindValue)
			if (snap !== null) {
				out[name] = new DbCollection(snap.receiver, snap.elements)
				continue
			}
			// Unreachable: toBindings rejects non-scalar non-collection values.
			throw new Error(
				`bind value for '${name}' must be a scalar or a validated array/Set snapshot.`
			)
		}
		out[name] = new DbAtom(value as never)
	}
	return out
}

/**
 * Compile a key/column selector to its IR: `parseValue(u => u.dept)`.
 *
 * Accepts expression and block bodies. Pass `scope` for join keys so the column is
 * qualified with its side (`'outer'` → `__outer.dept`).
 *
 * @param selector - `(entry) => value` lambda
 * @param scope - optional join side to qualify the column with
 * @returns `DbValue` IR for the selector
 * @throws when the source is not a function, or the body has no return value
 */
export function parseValue<Entry, Output>(
	selector: (entry: Entry) => Output,
	scopeOrBindings?: ParseScope | Bindings,
	maybeBindings?: Bindings
): DbValue {
	const source = selector.toString()
	const ast = parse(source, { ecmaVersion: 2020 })

	// Find the function body, supporting both arrow and regular functions
	let functionNode = ast.body[0] as any
	while (functionNode.type === 'ExpressionStatement') {
		functionNode = functionNode.expression
	}
	if (
		functionNode.type !== 'FunctionDeclaration' &&
		functionNode.type !== 'ArrowFunctionExpression'
	) {
		throw new Error('Expected a function or arrow function')
	}

	const scope: ParseScope | undefined =
		typeof scopeOrBindings === 'string' ? scopeOrBindings : undefined
	const bindings: Bindings =
		typeof scopeOrBindings === 'string'
			? (maybeBindings ?? {})
			: ((scopeOrBindings as Bindings) ?? {})
	// Map the lambda parameter to the join-side sentinel so member
	// expressions compile scope-qualified (`__outer.dept`).
	const params = functionNode.params
	const variableMap: Record<string, DbValue> = withBindingsScope(
		scope !== undefined && params.length === 1 && params[0].type === 'Identifier'
			? { [params[0].name]: scopeSentinel(scope) }
			: {},
		bindings
	)

	// Extract the actual expression from the function body
	const body = functionNode.body
	if (body.type === 'BlockStatement') {
		// For block statements, get the first statement
		const statement = body.body[0]
		if (statement.type === 'ReturnStatement') {
			return toDbValue(parseExpression(statement.argument as Expression, variableMap), {})
		}
		throw new Error('Expected a return statement in the function body')
	}

	// For arrow functions with implicit return, the body is already the expression
	return toDbValue(parseExpression(body as Expression, variableMap), {})
}

/**
 * Compile a two-parameter join projection: `parseJoinResult((o, i) => ({ … }))`.
 * The outer param maps to `__outer.*`, the inner to `__inner.*` so the engine can
 * qualify each column with its table alias.
 *
 * @param result - `(outer, inner | null) => object` projection (inner is `null` on left-join miss)
 * @returns `DbObject` IR with scope-qualified columns
 * @throws when params are not exactly two identifiers, or the body is not an object literal
 */
export function parseJoinResult<Outer, Inner, Result>(
	result: (outer: Outer, inner: Inner | null) => Result,
	bindings: Bindings = {}
): DbObject<Result> {
	const source = result.toString()
	const ast = parse(source, { ecmaVersion: 2020 })

	// Find the function body, supporting both arrow and regular functions
	let functionNode = ast.body[0] as any
	while (functionNode.type === 'ExpressionStatement') {
		functionNode = functionNode.expression
	}
	if (
		functionNode.type !== 'FunctionDeclaration' &&
		functionNode.type !== 'ArrowFunctionExpression'
	) {
		throw new Error('Expected a function or arrow function')
	}

	// Get the function parameters
	const params = functionNode.params
	if (params.length !== 2) {
		throw new Error('Expected exactly two parameters: outer and inner')
	}

	const outerParam = params[0]
	const innerParam = params[1]

	if (outerParam.type !== 'Identifier' || innerParam.type !== 'Identifier') {
		throw new Error('Parameters must be identifiers')
	}

	// `o` → `__outer.*`, `i` → `__inner.*` so the engine can qualify each
	// column with its table alias (see engine.ts join compiler).
	const joinVarMap: Record<string, DbValue> = withBindingsScope(
		{
			[outerParam.name]: new DbVariable('__outer', {}),
			[innerParam.name]: new DbVariable('__inner', {}),
		},
		bindings
	)

	// Extract the actual expression from the function body
	const body = functionNode.body
	const expr =
		body.type === 'BlockStatement'
			? (() => {
					const ret = body.body.find((s: any) => s.type === 'ReturnStatement')
					if (!ret?.argument) {
						throw new Error('Expected a return statement in the function body')
					}
					return ret.argument
				})()
			: body
	const properties: Record<string, DbValue> = {}

	for (const prop of expr.properties) {
		if (prop.type === 'Property') {
			const key =
				prop.key.type === 'Identifier' ? prop.key.name : String((prop.key as Literal).value)

			// Parse the value expression, replacing references to outer/inner parameters
			const valueExpr = prop.value as Expression
			const parsedValue = toDbValue(parseExpression(valueExpr, joinVarMap), {})

			properties[key] = parsedValue
		}
		// Skip spread elements and method definitions as they're not supported in our object literals
	}

	return new DbObject<Result>(properties as AnalyzedObject<Result>)
}

/**
 * Compile a group projection: `parseGroupResult((key, entries) => ({ … }))`.
 * The key param maps to the `__key` sentinel, `entries` to the `__items` aggregate
 * sentinel (captured in `nodes.ts` as `__count`/`__sum`/… with `where` filters).
 *
 * @param resultSelector - `(key, entries) => object` projection
 * @returns `DbObject` IR with key refs + aggregate sentinels
 * @throws when params are not exactly two identifiers, or the body is not an object literal
 */
export function parseGroupResult<Entry, Key, Result>(
	resultSelector: (key: Key, entries: SyncQueryable<Entry>) => Result,
	bindings: Bindings = {}
): DbObject<Result> {
	const source = resultSelector.toString()
	const ast = parse(source, { ecmaVersion: 2020 })

	// Find the function body, supporting both arrow and regular functions
	let functionNode = ast.body[0] as any
	while (functionNode.type === 'ExpressionStatement') {
		functionNode = functionNode.expression
	}
	if (
		functionNode.type !== 'FunctionDeclaration' &&
		functionNode.type !== 'ArrowFunctionExpression'
	) {
		throw new Error('Expected a function or arrow function')
	}

	// Get the function parameters
	const params = functionNode.params
	if (params.length !== 2) {
		throw new Error('Expected exactly two parameters: key and entries')
	}

	const keyParam = params[0]
	const itemsParam = params[1]

	if (keyParam.type !== 'Identifier' || itemsParam.type !== 'Identifier') {
		throw new Error('Parameters must be identifiers')
	}

	// Extract the actual expression from the function body
	const expr = functionNode.body
	const properties: Record<string, DbValue> = {}

	// `key` → group key, `entries` → aggregate sentinel (see nodes.ts capture).
	const groupVarMap: Record<string, DbValue> = withBindingsScope(
		{
			[keyParam.name]: new DbVariable('__key', {}),
			[itemsParam.name]: new DbVariable('__items', {}),
		},
		bindings
	)

	for (const prop of expr.properties) {
		if (prop.type === 'Property') {
			const key =
				prop.key.type === 'Identifier' ? prop.key.name : String((prop.key as Literal).value)

			// Parse the value expression, replacing references to key and entries parameters
			const valueExpr = prop.value as Expression
			const parsedValue = toDbValue(parseExpression(valueExpr, groupVarMap), {})

			properties[key] = parsedValue
		}
		// Skip spread elements and method definitions as they're not supported in our object literals
	}

	return new DbObject<Result>(properties as AnalyzedObject<Result>)
}

/** Parse a HAVING predicate in the same key/aggregate scope as a group projection. */
export function parseGroupPredicate<Entry, Key>(
	predicate: (key: Key, entries: SyncQueryable<Entry>) => boolean,
	bindings: Bindings = {}
): DbValue {
	const ast = parse(`(${predicate.toString()})`, { ecmaVersion: 2020 })
	const fn = (ast.body[0] as any).expression
	if (
		!['ArrowFunctionExpression', 'FunctionExpression'].includes(fn.type) ||
		fn.params.length !== 2 ||
		fn.params.some((p: any) => p.type !== 'Identifier')
	) {
		throw new Error('HAVING requires exactly two identifier parameters: key and entries')
	}
	const body =
		fn.body.type === 'BlockStatement'
			? fn.body.body.find((n: any) => n.type === 'ReturnStatement')?.argument
			: fn.body
	if (!body) throw new Error('HAVING requires a predicate expression')
	const groupName = fn.params[1].name
	const validate = (node: any): void => {
		if (!node || typeof node !== 'object') return
		if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
			let root = node.callee.object
			while (root.type === 'CallExpression' && root.callee.type === 'MemberExpression')
				root = root.callee.object
			if (
				root.type === 'Identifier' &&
				root.name === groupName &&
				!['where', 'count', 'sum', 'avg', 'min', 'max'].includes(node.callee.property.name)
			) {
				throw new Error(
					`Unsupported HAVING group member '${node.callee.property.name}': use key or count/sum/avg/min/max`
				)
			}
		}
		for (const value of Object.values(node)) {
			if (Array.isArray(value)) value.forEach(validate)
			else if (value && typeof value === 'object') validate(value)
		}
	}
	validate(body)
	return toDbValue(
		parseExpression(
			body,
			withBindingsScope(
				{
					[fn.params[0].name]: new DbVariable('__key', {}),
					[fn.params[1].name]: new DbVariable('__items', {}),
				},
				bindings
			)
		),
		{}
	)
}

/**
 * Compile a group-join projection: `parseGroupJoinResult((o, g) => ({ … }))`.
 * The outer param maps to `__outer.*`, the group param to the `__items` sentinel
 * (aggregates only — `g.count()`, `g.sum(…)`).
 *
 * @param result - `(outer, group) => object` projection
 * @returns `DbObject` IR with scope-qualified outer columns + group aggregates
 * @throws when params are not exactly two identifiers, or the body is not an object literal
 */
export function parseGroupJoinResult<Outer, Inner, Result>(
	result: (outer: Outer, group: SyncQueryable<Inner>) => Result,
	bindings: Bindings = {}
): DbObject<Result> {
	const source = result.toString()
	const ast = parse(source, { ecmaVersion: 2020 })
	let functionNode = ast.body[0] as any
	while (functionNode.type === 'ExpressionStatement') {
		functionNode = functionNode.expression
	}
	if (
		functionNode.type !== 'FunctionDeclaration' &&
		functionNode.type !== 'ArrowFunctionExpression'
	) {
		throw new Error('Expected a function or arrow function')
	}
	const params = functionNode.params
	if (params.length !== 2) {
		throw new Error('Expected exactly two parameters: outer and group')
	}
	const outerParam = params[0]
	const groupParam = params[1]
	if (outerParam.type !== 'Identifier' || groupParam.type !== 'Identifier') {
		throw new Error('Parameters must be identifiers')
	}
	// `o` → `__outer.*`, `g` → `__items` group sentinel (aggregates only).
	const joinVarMap: Record<string, DbValue> = withBindingsScope(
		{
			[outerParam.name]: new DbVariable('__outer', {}),
			[groupParam.name]: new DbVariable('__items', {}),
		},
		bindings
	)
	const body = functionNode.body
	const expr =
		body.type === 'BlockStatement'
			? (() => {
					const ret = body.body.find((s: any) => s.type === 'ReturnStatement')
					if (!ret?.argument) {
						throw new Error('Expected a return statement in the function body')
					}
					return ret.argument
				})()
			: body
	const properties: Record<string, DbValue> = {}
	for (const prop of expr.properties) {
		if (prop.type === 'Property') {
			const key =
				prop.key.type === 'Identifier' ? prop.key.name : String((prop.key as Literal).value)
			const valueExpr = prop.value as Expression
			properties[key] = toDbValue(parseExpression(valueExpr, joinVarMap), {})
		}
	}
	return new DbObject<Result>(properties as AnalyzedObject<Result>)
}

/**
 * Compile a scalar (non-object) selector: `parseScalarLambda(u => u.age + 1)`.
 * Object-literal bodies stay leaves here — object shapes go through `parseObject`.
 *
 * @param selector - `(entry) => scalar` lambda
 * @returns `DbValue` IR for the scalar expression
 * @throws when the source is not a function, or the body has no return value
 */
export function parseScalarLambda<Entry, Output>(
	selector: (entry: Entry) => Output,
	bindings: Bindings = {}
): DbValue {
	const source = selector.toString()
	const ast = parse(source, { ecmaVersion: 2020 })
	let fn = ast.body[0] as any
	while (fn.type === 'ExpressionStatement') fn = fn.expression
	if (fn.type !== 'FunctionDeclaration' && fn.type !== 'ArrowFunctionExpression')
		throw new Error('Expected a function or arrow function')
	const params = fn.params
	const paramMap: Record<string, DbValue> = {}
	if (params.length === 1 && params[0].type === 'Identifier')
		paramMap[params[0].name] = new DbVariable(params[0].name, {})
	const variableMap: Record<string, DbValue> = withBindingsScope(paramMap, bindings)
	const body = fn.body
	const expr: Expression =
		body.type === 'BlockStatement'
			? (() => {
					const ret = body.body.find((s: any) => s.type === 'ReturnStatement')
					if (!ret?.argument) throw new Error('Expected a return statement')
					return ret.argument as Expression
				})()
			: (body as Expression)
	return toDbValue(parseExpression(expr, variableMap), {})
}

/**
 * Compile a two-parameter boolean predicate to its IR: `parseBinaryPredicate((t, s) => t.id === s.id)`.
 *
 * The first param maps to `__outer.*`, the second to `__inner.*` (same scoping as
 * `parseJoinResult`), so merge match expressions compile with table aliases.
 *
 * @param predicate - `(target, source) => boolean` lambda
 * @returns `DbValue` IR for the predicate
 * @throws when params are not exactly two identifiers, or the body has no return value
 */
export function parseBinaryPredicate<Target, Source>(
	predicate: (target: Target, source: Source) => boolean,
	bindings: Bindings = {}
): DbValue {
	const source = predicate.toString()
	const ast = parse(source, { ecmaVersion: 2020 })
	let functionNode = ast.body[0] as any
	while (functionNode.type === 'ExpressionStatement') functionNode = functionNode.expression
	if (
		functionNode.type !== 'FunctionDeclaration' &&
		functionNode.type !== 'ArrowFunctionExpression'
	) {
		throw new Error('Expected a function or arrow function')
	}
	const params = functionNode.params
	if (params.length !== 2 || params[0].type !== 'Identifier' || params[1].type !== 'Identifier') {
		throw new Error('Expected exactly two parameters: target and source')
	}
	const varMap: Record<string, DbValue> = withBindingsScope(
		{
			[params[0].name]: new DbVariable('__outer', {}),
			[params[1].name]: new DbVariable('__inner', {}),
		},
		bindings
	)
	const body = functionNode.body
	const expr =
		body.type === 'BlockStatement'
			? (() => {
					const ret = body.body.find((s: any) => s.type === 'ReturnStatement')
					if (!ret?.argument) {
						throw new Error('Expected a return statement in the function body')
					}
					return ret.argument
				})()
			: body
	return toDbValue(parseExpression(expr, varMap), {})
}

/**
 * Compile a two-parameter object projection to its IR: `parseBinaryObject((t, s) => ({ gifts: s.total }))`.
 *
 * Scoping matches `parseBinaryPredicate`: first param → `__outer.*`, second → `__inner.*`.
 *
 * @param selector - `(target, source) => object` lambda
 * @returns `DbObject` IR with scope-qualified columns
 * @throws when params are not exactly two identifiers, or the body is not an object literal
 */
export function parseBinaryObject<Target, Source, Result>(
	selector: (target: Target, source: Source) => Result,
	bindings: Bindings = {}
): DbObject<Result> {
	const source = selector.toString()
	const ast = parse(source, { ecmaVersion: 2020 })
	let functionNode = ast.body[0] as any
	while (functionNode.type === 'ExpressionStatement') functionNode = functionNode.expression
	if (
		functionNode.type !== 'FunctionDeclaration' &&
		functionNode.type !== 'ArrowFunctionExpression'
	) {
		throw new Error('Expected a function or arrow function')
	}
	const params = functionNode.params
	if (params.length !== 2 || params[0].type !== 'Identifier' || params[1].type !== 'Identifier') {
		throw new Error('Expected exactly two parameters: target and source')
	}
	const varMap: Record<string, DbValue> = withBindingsScope(
		{
			[params[0].name]: new DbVariable('__outer', {}),
			[params[1].name]: new DbVariable('__inner', {}),
		},
		bindings
	)
	const body = functionNode.body
	const expr =
		body.type === 'BlockStatement'
			? (() => {
					const ret = body.body.find((s: any) => s.type === 'ReturnStatement')
					if (!ret?.argument) {
						throw new Error('Expected a return statement in the function body')
					}
					return ret.argument
				})()
			: body
	if (expr.type !== 'ObjectExpression') {
		throw new Error('Expected an object literal in the function body')
	}
	const properties: Record<string, DbValue> = {}
	for (const prop of expr.properties) {
		if (prop.type === 'Property') {
			const key =
				prop.key.type === 'Identifier' ? prop.key.name : String((prop.key as Literal).value)
			properties[key] = toDbValue(parseExpression(prop.value as Expression, varMap), {})
		}
	}
	return new DbObject<Result>(properties as AnalyzedObject<Result>)
}

/**
 * Compile a single-parameter source object projection to its IR:
 * `parseSourceObject((s) => ({ id: s.id, gifts: s.total }))`.
 *
 * The param maps to the `__inner.*` scope (same convention as `parseJoinResult`),
 * so merge `whenNotMatched` value expressions compile against the source row.
 *
 * @param selector - `(source) => object` lambda
 * @returns `DbObject` IR with source-scoped columns
 * @throws when the param is not a single identifier, or the body is not an object literal
 */
export function parseSourceObject<Source, Result>(
	selector: (source: Source) => Result,
	bindings: Bindings = {}
): DbObject<Result> {
	const source = selector.toString()
	const ast = parse(source, { ecmaVersion: 2020 })
	let functionNode = ast.body[0] as any
	while (functionNode.type === 'ExpressionStatement') functionNode = functionNode.expression
	if (
		functionNode.type !== 'FunctionDeclaration' &&
		functionNode.type !== 'ArrowFunctionExpression'
	) {
		throw new Error('Expected a function or arrow function')
	}
	const params = functionNode.params
	if (params.length !== 1 || params[0].type !== 'Identifier') {
		throw new Error('Expected exactly one parameter: source')
	}
	const varMap: Record<string, DbValue> = withBindingsScope(
		{
			[params[0].name]: new DbVariable('__inner', {}),
		},
		bindings
	)
	const body = functionNode.body
	const expr =
		body.type === 'BlockStatement'
			? (() => {
					const ret = body.body.find((s: any) => s.type === 'ReturnStatement')
					if (!ret?.argument) {
						throw new Error('Expected a return statement in the function body')
					}
					return ret.argument
				})()
			: body
	if (expr.type !== 'ObjectExpression') {
		throw new Error('Expected an object literal in the function body')
	}
	const properties: Record<string, DbValue> = {}
	for (const prop of expr.properties) {
		if (prop.type === 'Property') {
			const key =
				prop.key.type === 'Identifier' ? prop.key.name : String((prop.key as Literal).value)
			properties[key] = toDbValue(parseExpression(prop.value as Expression, varMap), {})
		}
	}
	return new DbObject<Result>(properties as AnalyzedObject<Result>)
}
