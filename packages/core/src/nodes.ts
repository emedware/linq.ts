import type { Expression, Identifier, PrivateIdentifier } from 'acorn'
import { collectionSnapshotOf, toBindings } from './bindings'
import { DbAtom, DbCollection, DbObject, DbOperator, type DbValue, DbVariable } from './lx-types'

type BinaryOperator = string
type UnaryOperator = '!' | '-' | '+'
type TernaryOperator = '?:'

/** One `entries.where(pred)` link peeled off an aggregate chain (outermost first). */
export type AggFilter = { predicate: PredicateNode }
/** Grouped-entries aggregation IR: `entries.count()` / `entries.sum(u => u.age)` (+ `where` filters). */
export type AggIr = {
	agg: '__count' | '__sum' | '__avg' | '__min' | '__max'
	/** Selector lambda body (`count()` has none). */
	arg?: PredicateNode
	/** Chained `entries.where(...).<agg>` filters, outermost first. */
	filters?: AggFilter[]
}

type UnaryNode = { type: 'unary'; operator: UnaryOperator; argument: PredicateNode }
type TernaryNode = {
	type: 'ternary'
	operator: TernaryOperator
	condition: PredicateNode
	consequent: PredicateNode
	alternate: PredicateNode
}
type CallNode = { type: 'call'; name: string; args: PredicateNode[] }
/** Bound collection membership receiver (`ids` in `ids.includes(u.id)`). */
export type CollectionNode = {
	type: 'collection'
	receiver: 'array' | 'set'
	values: (number | string | boolean | null)[]
}
/** Grouped-entries aggregation (`entries.count()`, `entries.where(..).sum(..)`). */
type AggNode = { type: 'agg'; agg: AggIr }
type ObjectNode = { type: 'object'; properties: { key: string; value: PredicateNode }[] }
type TemplateNode = { type: 'template'; parts: (PredicateNode | { type: 'raw'; value: string })[] }
type MemberNode = { type: 'member'; object: string | null; property: string }
type PredicateNode =
	| { type: 'binary'; operator: BinaryOperator; left: PredicateNode; right: PredicateNode }
	| UnaryNode
	| TernaryNode
	| CallNode
	| CollectionNode
	| AggNode
	| ObjectNode
	| TemplateNode
	| MemberNode
	| { type: 'literal'; value: any }
	| { type: 'identifier'; name: string }

/**
 * Lower a parsed predicate node to `DbValue` IR.
 *
 * @param node - predicate AST from `parseExpression`
 * @param variableMap - lambda params / sentinels (`__outer`, `__inner`, `__key`, `__items`) to `DbVariable`
 * @returns `DbValue` IR (`DbVariable` columns, `DbAtom` literals, `DbOperator` ops)
 * @throws on free identifiers (closure locals — inline as literals) or unsupported node types
 */
export function toDbValue(node: PredicateNode, variableMap: Record<string, DbValue>): DbValue {
	switch (node.type) {
		case 'binary': {
			const left = toDbValue(node.left, variableMap)
			const right = toDbValue(node.right, variableMap)
			return new DbOperator(node.operator, left, right)
		}
		case 'unary': {
			const argument = toDbValue(node.argument, variableMap)
			return new DbOperator(node.operator, argument)
		}
		case 'ternary': {
			const condition = toDbValue(node.condition, variableMap)
			const consequent = toDbValue(node.consequent, variableMap)
			const alternate = toDbValue(node.alternate, variableMap)
			return new DbOperator(node.operator, condition, consequent, alternate)
		}
		case 'call': {
			const args = node.args.map((arg, index) => {
				if (node.name === 'includes' && index === 0 && arg.type === 'collection') {
					return new DbCollection(arg.receiver, arg.values)
				}
				return toDbValue(arg, variableMap)
			})
			if (node.name === 'includes') {
				// Normalized membership: `DbCollection` receiver + one scalar
				// expression. String `.includes(column, search)` keeps its own
				// path (`DbVariable` receiver, literal search); only the
				// collection-receiver shape normalizes here.
				if (!(args[0] instanceof DbCollection)) {
					return new DbOperator(node.name, ...(args as DbValue[]))
				}
				const needle = args[1]
				if (needle instanceof DbCollection || needle instanceof DbObject) {
					throw new Error(
						'Collection membership takes a scalar value expression; nested collections and object shapes are not supported.'
					)
				}
				if (needle instanceof DbOperator && needle.operator.startsWith('__')) {
					throw new Error(
						`Collection membership takes a scalar value expression; group aggregate '${needle.operator}' is not supported here.`
					)
				}
				return new DbOperator('includes', args[0], needle as DbValue)
			}
			return new DbOperator(node.name, ...args)
		}
		case 'collection': {
			// Collection nodes only appear as membership receivers (`ids` in
			// `ids.includes(u.id)`); any other use is a composition error, not
			// a column reference. Membership calls consume this node in
			// `parseExpression` — reaching `toDbValue` means scalar context.
			throw new Error(
				'Collection bindings can only be used as a membership receiver (`ids.includes(x)` for arrays, `ids.has(x)` for Sets); projecting or comparing a collection directly is not supported.'
			)
		}
		case 'agg': {
			const parts: (DbValue | DbObject<any>)[] = node.agg.arg
				? [toDbValue(node.agg.arg, variableMap)]
				: []
			const op = new DbOperator(node.agg.agg, ...parts)
			// Filters travel on the sentinel so groupBy can lower them to
			// `FILTER`/`CASE` without a second parse. `operands[-n]` markers
			// reuse DbOperator's shape without touching its type logic.
			if (node.agg.filters !== undefined) {
				;(op as any).aggFilters = node.agg.filters.map((f) => toDbValue(f.predicate, variableMap))
			}
			return op
		}
		case 'template': {
			const args = node.parts.map((part) =>
				part.type === 'raw' ? new DbAtom(part.value) : toDbValue(part, variableMap)
			)
			return new DbOperator('concat', ...args)
		}
		case 'object': {
			const properties: Record<string, DbValue> = {}
			for (const { key, value } of node.properties) {
				properties[key] = toDbValue(value, variableMap)
			}
			return new DbObject(properties)
		}
		case 'member': {
			// `key` / `entries` map to sentinels in parseGroupResult; preserve
			// `key.<col>` as `__key.<col>` so groupBy can tell a key
			// reference from a plain column of the same name. `__outer` /
			// `__inner` are the join-result params (see parseJoinResult).
			// A bare `key` parses as member(object=`__key`, property=`__key`)
			// (the identifier maps to the sentinel first): normalize to `__key`.
			if ((node as MemberNode).object === '__key' && (node as MemberNode).property === '__key') {
				return new DbVariable('__key', variableMap)
			}
			if ((node as MemberNode).object === '__key') {
				return new DbVariable(`__key.${node.property}`, variableMap)
			}
			if ((node as MemberNode).object === '__outer') {
				return new DbVariable(`__outer.${node.property}`, variableMap)
			}
			if ((node as MemberNode).object === '__inner') {
				return new DbVariable(`__inner.${node.property}`, variableMap)
			}
			return new DbVariable(node.property, variableMap)
		}
		case 'literal': {
			return new DbAtom(node.value)
		}
		case 'identifier': {
			// Free identifiers are NOT columns. The lambda parameter's
			// properties arrive as `member` nodes; a bare identifier here is
			// a closure local (e.g. `evil` in `u.name === evil`), which the
			// remote provider cannot capture. Fail explicitly instead of
			// silently compiling it as a `??` column reference.
			throw new Error(
				`Unsupported free identifier '${node.name}': only lambda-parameter properties can be compiled. ` +
					`Inline the value as a literal, bind it with \`.bind({ ${node.name} })\` before this operator, or pass it through a supported operator.`
			)
		}
	}
	throw new Error(`Unsupported node type: ${(node as any).type}`)
}

const jsOperators: Record<string, undefined | string> = {
	'==': '=',
	'!=': '!=',
	'===': '=',
	'!==': '!=',
}

/**
 * Extract the expression body of an arrow/`function` lambda, unwrapping block
 * bodies via their `return` statement.
 *
 * @param lambda - raw function AST node
 * @param what - selector name used in error messages
 * @returns the lambda's expression body
 * @throws when the body has no returnable expression
 */
export function parseLambdaBody(lambda: any, what: string): Expression {
	const body = lambda.body
	if (body.type === 'BlockStatement') {
		const ret = body.body.find((s: any) => s.type === 'ReturnStatement')
		if (!ret?.argument) {
			throw new Error(`Unsupported call: '${what}' selector must return an expression`)
		}
		return ret.argument as Expression
	}
	return body as Expression
}

/**
 * Parse a single-parameter lambda: `(entry) => …` (arrow or `function` form).
 *
 * @param arg - raw function AST node
 * @param what - selector name used in error messages
 * @returns parameter name plus the lambda body expression
 * @throws when `arg` is not a one-identifier-parameter function
 */
export function parseOneParamLambda(arg: any, what: string): { param: string; body: Expression } {
	if (arg?.type !== 'ArrowFunctionExpression' && arg?.type !== 'FunctionExpression') {
		throw new Error(`Unsupported call: '${what}' takes a single (entry) => ... selector`)
	}
	if (arg.params.length !== 1 || arg.params[0].type !== 'Identifier') {
		throw new Error(`Unsupported call: '${what}' selector must take one parameter`)
	}
	return { param: arg.params[0].name, body: parseLambdaBody(arg, what) }
}

/**
 * Parse an `acorn` expression into a `PredicateNode`: identifiers, literals,
 * member access, binary/logical, template literals (→ `concat`), unary, ternary,
 * calls, and group aggregates (`entries.count/sum/avg/min/max`, incl. `where` chains).
 * `a?.b` unwraps like `.`; `==`/`===` normalize to `=` (`!=`/`!==` to `!=`).
 *
 * @param expr - `acorn` expression node
 * @param variableMap - lambda params / sentinels to `DbVariable` (for member resolution)
 * @returns parsed predicate node
 * @throws on unsupported call shapes or expression types
 */
export function parseExpression(
	expr: Expression | PrivateIdentifier,
	variableMap: Record<string, DbValue> = {}
): PredicateNode {
	// `a?.b` parses as ChainExpression(OptionalMemberExpression) — unwrap
	// to the inner member so optional chaining behaves like `.`.
	if ((expr as any).type === 'ChainExpression') {
		return parseExpression((expr as any).expression as Expression, variableMap)
	}
	if (expr.type === 'ArrayExpression') {
		const values = expr.elements.map((element) => {
			if (element === null || element.type === 'SpreadElement') {
				throw new Error('Collection literals must be dense scalar arrays without spreads.')
			}
			const value = toDbValue(parseExpression(element, variableMap), variableMap)
			if (!(value instanceof DbAtom)) {
				throw new Error(
					'Collection literals require scalar constants; row expressions are not supported.'
				)
			}
			return value.value
		})
		// Reuse collection validation so literals and explicit bindings have
		// identical element and null semantics. No binding is needed by callers.
		const snapshot = collectionSnapshotOf(toBindings({ literal: values }).literal)!
		return { type: 'collection', receiver: 'array', values: snapshot.elements }
	}
	if (expr.type === 'Identifier') {
		const name = expr.name
		if (name in variableMap) {
			const mapped = variableMap[name]
			// Bound identifiers (`DbAtom`) lower exactly like inlined literals:
			// return the literal node so `toDbValue` emits `?` with the value.
			if (mapped instanceof DbAtom) return { type: 'literal', value: mapped.value }
			// Bound collections (`DbCollection`) travel as collection nodes so
			// membership receivers keep their array/Set identity; scalar
			// contexts reject them explicitly in `toDbValue` (never a column).
			if (mapped instanceof DbCollection)
				return { type: 'collection', receiver: mapped.receiver, values: mapped.snapshot() }
			const vname = (mapped as DbVariable).name
			// Sentinels (`__key`, `__items`) travel in `object` so member
			// handling can tell `key.<col>` from a plain column; the old
			// shape (property only) collapsed that distinction.
			return { type: 'member', object: vname, property: vname }
		}
		return { type: 'identifier', name }
	}

	if (expr.type === 'Literal') {
		return { type: 'literal', value: expr.value }
	}

	if (
		expr.type === 'MemberExpression' ||
		(expr as unknown as { type: string }).type === 'OptionalMemberExpression'
	) {
		const anyExpr = expr as unknown as {
			property: Identifier | PrivateIdentifier
			object: Expression | PrivateIdentifier
		}
		const property = (anyExpr.property as Identifier | PrivateIdentifier).name
		// Carry the object name so `key.<col>` (group key ref) stays
		// distinguishable from a plain `<col>` column reference. The object
		// is the lambda param for normal queries (`u.age` → object `u`),
		// or the sentinel `__key` inside parseGroupResult.
		const object =
			anyExpr.object.type === 'Identifier'
				? ((variableMap[anyExpr.object.name] as DbVariable | undefined)?.name ??
					anyExpr.object.name)
				: null
		return { type: 'member', object, property }
	}

	if (expr.type === 'BinaryExpression') {
		const operator = (jsOperators[expr.operator] ?? expr.operator) as BinaryOperator
		return {
			type: 'binary',
			operator,
			left: parseExpression(expr.left, variableMap),
			right: parseExpression(expr.right, variableMap),
		}
	}

	if (expr.type === 'LogicalExpression') {
		// `&&`, `||`, `??` parse as LogicalExpression (not BinaryExpression) in acorn
		return {
			type: 'binary',
			operator: expr.operator as BinaryOperator,
			left: parseExpression(expr.left as Expression, variableMap),
			right: parseExpression(expr.right as Expression, variableMap),
		}
	}

	if (expr.type === 'TemplateLiteral') {
		// `${u.name} ${u.email}` → template parts; empty raws are dropped so
		// leading/trailing interpolations don't add junk empty-string args
		const parts: TemplateNode['parts'] = []
		const quasis = (expr as any).quasi ?? (expr as any).quasis
		const expressions = (expr as any).expression ?? (expr as any).expressions
		for (let i = 0; i < quasis.length; i++) {
			const cooked = quasis[i].value?.cooked ?? quasis[i].value?.raw ?? ''
			if (cooked !== '') {
				parts.push({ type: 'raw', value: cooked })
			}
			if (i < expressions.length) {
				parts.push(parseExpression(expressions[i] as Expression, variableMap))
			}
		}
		return { type: 'template', parts }
	}

	if (expr.type === 'UnaryExpression') {
		const operator = expr.operator as UnaryOperator
		// Unary minus on a numeric literal folds to a negative literal, so
		// `-1` parses as DbAtom(-1) rather than DbOperator('-', DbAtom(1)).
		// Any other unary form (incl. `-x`) stays a DbOperator node.
		if (
			operator === '-' &&
			expr.argument.type === 'Literal' &&
			typeof expr.argument.value === 'number'
		) {
			return { type: 'literal', value: -expr.argument.value }
		}
		if (
			operator === '+' &&
			expr.argument.type === 'Literal' &&
			typeof expr.argument.value === 'number'
		) {
			return { type: 'literal', value: expr.argument.value }
		}
		return {
			type: 'unary',
			operator,
			argument: parseExpression(expr.argument, variableMap),
		}
	}

	if (expr.type === 'ConditionalExpression') {
		return {
			type: 'ternary',
			operator: '?:',
			condition: parseExpression(expr.test, variableMap),
			consequent: parseExpression(expr.consequent, variableMap),
			alternate: parseExpression(expr.alternate, variableMap),
		}
	}

	if (expr.type === 'CallExpression') {
		const callee = expr.callee
		if (callee.type === 'MemberExpression') {
			const property = (callee.property as Identifier | PrivateIdentifier).name
			const applied = parseExpression(callee.object as Expression, variableMap)
			// `entries.count()` / `entries.sum(i => i.age)` — the entries-parameter
			// aggregates captured for groupBy. `entries` was mapped to the
			// `__items` sentinel, which surfaces here as a member node.
			// Anything else (e.g. `u.name.startsWith(..)`) is a normal call.
			const isItemsRef =
				(applied.type === 'identifier' && applied.name === '__items') ||
				(applied.type === 'member' && (applied as MemberNode).property === '__items')
			// `entries.where(p).count()` / `.sum(..)`: peel `where` links off the
			// applied chain, outermost where first, then capture the terminal
			// aggregate in the unified IR.
			const filters: AggFilter[] = []
			let itemsBase: PredicateNode = applied
			while (itemsBase.type === 'call' && itemsBase.name === 'where') {
				const [itemsArg, predArg] = itemsBase.args
				if (itemsArg === undefined || predArg === undefined) {
					break
				}
				filters.unshift({ predicate: predArg })
				itemsBase = itemsArg
			}
			const isFilteredItemsRef =
				filters.length > 0 &&
				((itemsBase.type === 'identifier' && itemsBase.name === '__items') ||
					(itemsBase.type === 'member' && (itemsBase as MemberNode).property === '__items'))
			if (property === 'count' && (isItemsRef || isFilteredItemsRef)) {
				// `entries.count()` or `entries.count(pred)` (filtered count);
				// non-arrow args (e.g. a lambda-less overload) are rejected.
				if (expr.arguments.length === 0) {
					return {
						type: 'agg',
						agg: { agg: '__count', ...(filters.length > 0 ? { filters } : {}) },
					}
				}
				if (expr.arguments.length === 1) {
					const { body } = parseOneParamLambda(expr.arguments[0] as any, 'count')
					const pred = parseExpression(body, variableMap)
					return {
						type: 'agg',
						agg: { agg: '__count', filters: [...filters, { predicate: pred }] },
					}
				}
				throw new Error(`Unsupported call: 'count' on a group takes no selector`)
			}
			if (
				(property === 'sum' || property === 'avg' || property === 'min' || property === 'max') &&
				(isItemsRef || isFilteredItemsRef)
			) {
				if (expr.arguments.length !== 1) {
					throw new Error(
						`Unsupported call: '${property}' on a group takes a single (entry) => ... selector`
					)
				}
				const { body } = parseOneParamLambda(expr.arguments[0] as any, property)
				// `entry.age` is a MemberExpression → plain column member node;
				// the lambda param needs no mapping since the object is ignored.
				const sel = parseExpression(body, variableMap)
				return {
					type: 'agg',
					agg: {
						agg: `__${property}` as AggIr['agg'],
						arg: sel,
						...(filters.length > 0 ? { filters } : {}),
					},
				}
			}
			// `entries.where(pred)` alone (still a chainable): remember the
			// filter as a `where` call node so a trailing `.<agg>` can peel it.
			if (property === 'where' && isItemsRef) {
				if (expr.arguments.length !== 1) {
					throw new Error(
						`Unsupported call: 'where' on a group takes a single (entry) => ... predicate`
					)
				}
				const { body } = parseOneParamLambda(expr.arguments[0] as any, 'where')
				const pred = parseExpression(body, variableMap)
				return { type: 'call', name: 'where', args: [applied, pred] }
			}
			// `Math.floor(x)` / `Math.abs(x)` — the only cross-provider math
			// surface (Array delegates to Math at runtime anyway).
			if (
				callee.object.type === 'Identifier' &&
				callee.object.name === 'Math' &&
				['floor', 'ceil', 'round', 'abs'].includes(property)
			) {
				return {
					type: 'call',
					name: property,
					args: expr.arguments.map((arg) => parseExpression(arg as Expression, variableMap)),
				}
			}
			// Bound-array `.includes(value)` / bound-Set `.has(value)`: one
			// boolean membership operation with exactly one scalar-expression
			// argument. Receiver identity comes from the scope construction
			// (`withBindingsScope` maps collections to `DbCollection`, not
			// `DbAtom`); the method name alone never implies membership —
			// string `.includes` (column receiver) still parses as a string
			// predicate below, and row-valued custom receivers reject.
			if (property === 'includes' || property === 'has') {
				const receiverNode = applied
				if (receiverNode.type === 'collection') {
					const expected = receiverNode.receiver === 'array' ? 'includes' : 'has'
					if (property !== expected) {
						throw new Error(
							`Unsupported collection call '${property}': bound ${receiverNode.receiver === 'array' ? 'arrays' : 'Sets'} use '${expected}(value)' with exactly one argument.`
						)
					}
					if (expr.arguments.length !== 1) {
						throw new Error(
							`Collection membership '${property}' takes exactly one argument, got ${expr.arguments.length}.`
						)
					}
					const arg = parseExpression(expr.arguments[0] as Expression, variableMap)
					// The argument must be a scalar expression (no nested
					// collections, no row aggregates); toDbValue rejects
					// collection contexts and unsupported shapes explicitly.
					return { type: 'call', name: 'includes', args: [receiverNode, arg] }
				}
			}
			return {
				type: 'call',
				name: property,
				args: [
					applied,
					...expr.arguments.map((arg) => parseExpression(arg as Expression, variableMap)),
				],
			}
		}
		throw new Error('Unsupported call expression')
	}

	throw new Error(`Unsupported expression type: ${expr.type}`)
}
