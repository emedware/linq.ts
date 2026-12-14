// DbValue IR -> MongoDB aggregation expression lowering.
//
// Every user value travels as `{ $literal: value }` so a bound string
// beginning with `$` can never become an operator position. Field access is
// restricted to declared scalar paths; projections suppress `_id` unless
// selected. Partial-object predicates validate scalar values at composition.
import {
	DbAtom,
	DbCollection,
	DbObject,
	DbOperator,
	type DbValue,
	DbVariable,
} from '@linq.ts/core/provide'
import { lookupField, type MongoCollectionSchema } from './schema'

export interface LowerContext {
	collection: string
	schema: MongoCollectionSchema | undefined
	scope?: Record<string, string>
	describe?: string
}
/** Wrap a user value so it can never be read as an operator object. */
export function literal(value: unknown): unknown {
	return { $literal: value === undefined ? null : value }
}
/** Resolve a column reference through declared schemas and join scopes. */
export function fieldRef(name: string, ctx: LowerContext): string {
	if (name.startsWith('__')) {
		if (name === '__outer' || name === '__inner') {
			throw new Error(`Bare '${name}' has no column: use '${name}.<field>'.`)
		}
		if (ctx.scope?.[name]) return ctx.scope[name]
		if (name.startsWith('__outer.') || name.startsWith('__inner.')) {
			const tail = name.slice(8)
			if (!tail || tail.includes('__')) {
				throw new Error(`Unsupported MongoDB scoped reference '${name}': use '<side>.<field>'.`)
			}
			const decl = lookupField(ctx.schema, tail)
			if (!decl) {
				throw new Error(
					`MongoDB field '${tail}' is not declared in the scalar schema for collection '${ctx.collection}': declare it to evaluate it.`
				)
			}
			return `$${tail}`
		}
		throw new Error(
			`Unsupported MongoDB reference '${name}': only declared scalar fields and scoped join keys can be evaluated.`
		)
	}
	if (name === '') throw new Error('Unsupported MongoDB empty field reference.')
	// After a select/join/groupBy reshapes the row, visible aliases resolve
	// through the scope to already-materialized server fields.
	if (ctx.scope?.[name]) return ctx.scope[name]
	const decl = lookupField(ctx.schema, name)
	if (!decl) {
		throw new Error(
			`MongoDB field '${name}' is not declared in the scalar schema for collection '${ctx.collection}': declare it to evaluate it.`
		)
	}
	return `$${name}`
}
/** Every declared-path variable referenced by an expression. */
export function collectFieldPaths(node: DbValue | DbObject<unknown>): string[] {
	const out: string[] = []
	const visit = (n: DbValue | DbObject<unknown>): void => {
		if (n instanceof DbVariable) {
			const nm: string = n.name
			if (!nm.startsWith('__')) out.push(nm)
			else if (nm.startsWith('__outer.') || nm.startsWith('__inner.')) out.push(nm.slice(8))
			return
		}
		if (n instanceof DbObject) {
			for (const v of Object.values(n.properties)) visit(v as DbValue)
			return
		}
		if (n instanceof DbOperator) {
			for (const o of n.operands) {
				if (o instanceof DbObject) visit(o)
				else visit(o as DbValue)
			}
		}
	}
	visit(node)
	return [...new Set(out)]
}
/** Fail before I/O when an expression touches an undeclared path. */
export function assertDeclaredPaths(node: DbValue | DbObject<unknown>, ctx: LowerContext): void {
	for (const p of collectFieldPaths(node)) fieldRef(p, ctx)
}
function esc(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
export function likeToRegex(pattern: string): string {
	let out = ''
	for (const ch of pattern) {
		if (ch === '%') out += '.*'
		else if (ch === '_') out += '.'
		else out += esc(ch)
	}
	return `^${out}$`
}
/** Lower a DbValue to an aggregation expression (no stages emitted). */
export function lowerValue(node: DbValue | DbObject<unknown>, ctx: LowerContext): unknown {
	if (node instanceof DbVariable) return fieldRef(node.name, ctx)
	if (node instanceof DbAtom) return literal(node.value)
	if (node instanceof DbCollection) {
		throw new Error(
			'Collection bindings can only be used as a membership receiver (`ids.includes(x)` / `ids.has(x)`): projecting or comparing a collection directly is not supported.'
		)
	}
	if (node instanceof DbObject) {
		throw new Error('DbObject cannot be compiled to a scalar MongoDB expression.')
	}
	if (node instanceof DbOperator) return lowerOperator(node, ctx)
	throw new Error('Unsupported predicate structure for MongoDB.')
}
function lowerOperator(node: DbOperator<string>, ctx: LowerContext): unknown {
	const op = node.operator
	const ops = node.operands as DbValue[]
	const one = (i: number): unknown => lowerValue(ops[i], ctx)
	const cmp: Record<string, string> = {
		'=': '$eq',
		'!=': '$ne',
		'<': '$lt',
		'>': '$gt',
		'<=': '$lte',
		'>=': '$gte',
	}
	if (op in cmp) {
		if (ops.length !== 2) throw new Error(`Comparison operator '${op}' requires exactly 2 operands`)
		return { [cmp[op]]: [one(0), one(1)] }
	}
	if (op === '&&' || op === '||') {
		if (ops.length < 2) throw new Error(`Logical operator '${op}' requires at least 2 operands`)
		return { [op === '&&' ? '$and' : '$or']: ops.map((_, i) => one(i)) }
	}
	if (op === '!') {
		if (ops.length !== 1) throw new Error(`Operator '!' requires exactly 1 operand`)
		return { $not: [one(0)] }
	}
	const arith: Record<string, string> = {
		'+': '$add',
		'-': '$subtract',
		'*': '$multiply',
		'/': '$divide',
		'%': '$mod',
	}
	if (op in arith) {
		if (ops.length !== 2) throw new Error(`Arithmetic operator '${op}' requires exactly 2 operands`)
		const kinds = [ops[0].type?.kind, ops[1].type?.kind]
		const strConcat =
			kinds.includes('string') ||
			(ops[0] instanceof DbAtom && typeof ops[0].value === 'string') ||
			(ops[1] instanceof DbAtom && typeof ops[1].value === 'string')
		if (op === '+' && strConcat) return { $concat: [one(0), one(1)] }
		return { [arith[op]]: [one(0), one(1)] }
	}
	if (op === 'isNull' || op === 'isNotNull') {
		if (ops.length !== 1) throw new Error(`Operator '${op}' requires exactly 1 operand`)
		const inner = one(0)
		return op === 'isNull' ? { $eq: [inner, literal(null)] } : { $ne: [inner, literal(null)] }
	}
	if (op === '??') {
		if (ops.length !== 2) throw new Error(`Operator '??' requires exactly 2 operands`)
		return { $ifNull: [one(0), one(1)] }
	}
	if (op === '?:') {
		if (ops.length !== 3) throw new Error(`Operator '?:' requires exactly 3 operands`)
		return condOp(one(0), one(1), one(2))
	}
	const unary: Record<string, string> = {
		toUpperCase: '$toUpper',
		toLowerCase: '$toLower',
		trim: '$trim',
		length: '$strLenCP',
		floor: '$floor',
		ceil: '$ceil',
		round: '$round',
		abs: '$abs',
	}
	if (op in unary) {
		if (ops.length !== 1) throw new Error(`Operator '${op}' requires exactly 1 operand`)
		return { [unary[op]]: one(0) }
	}
	if (op === 'substring') {
		if (ops.length < 2 || ops.length > 3)
			throw new Error(`Operator 'substring' requires 2 or 3 operands`)
		const args: unknown[] = [one(0), one(1)]
		if (ops.length === 3) args.push(one(2))
		return { $substrCP: args }
	}
	if (op === 'indexOf') {
		if (ops.length !== 2) throw new Error(`Operator 'indexOf' requires exactly 2 operands`)
		return { $indexOfCP: [one(0), one(1)] }
	}
	if (op === 'replace') {
		if (ops.length !== 3) throw new Error(`Operator 'replace' requires exactly 3 operands`)
		return { $replaceOne: { input: one(0), find: one(1), replacement: one(2) } }
	}
	if (op === 'concat') {
		if (ops.length === 0) throw new Error(`Operator 'concat' requires at least 1 operand`)
		return { $concat: ops.map((_, i) => one(i)) }
	}
	if (op === 'startsWith' || op === 'endsWith' || op === 'contains') {
		if (ops.length !== 2) throw new Error(`String operator '${op}' requires exactly 2 operands`)
		const search = ops[1]
		if (!(search instanceof DbAtom) || typeof search.value !== 'string') {
			throw new Error(
				`String operator '${op}' requires a literal string search argument, got a column or expression`
			)
		}
		if (op === 'contains')
			return { $gt: [{ $indexOfCP: [one(0), literal(search.value)] }, literal(-1)] }
		const pattern = op === 'startsWith' ? `^${esc(search.value)}` : `${esc(search.value)}$`
		return { $regexMatch: { input: one(0), regex: pattern } }
	}
	if (op === 'isEmpty' || op === 'isNullOrEmpty') {
		if (ops.length !== 1) throw new Error(`Operator '${op}' requires exactly 1 operand`)
		const inner = one(0)
		const empty = { $eq: [{ $strLenCP: inner }, literal(0)] }
		if (op === 'isEmpty') return empty
		return { $or: [{ $eq: [inner, literal(null)] }, empty] }
	}
	if (op === 'like') {
		if (ops.length !== 2) throw new Error(`Operator 'like' requires exactly 2 operands`)
		const pattern = ops[1]
		if (!(pattern instanceof DbAtom) || typeof pattern.value !== 'string') {
			throw new Error(`String operator 'like' requires a string literal search argument`)
		}
		return { $regexMatch: { input: one(0), regex: likeToRegex(pattern.value) } }
	}
	if (op === 'includes') {
		if (ops.length !== 2 || !(ops[0] instanceof DbCollection)) {
			throw new Error(
				"Collection membership 'includes' requires a bound array/Set snapshot and exactly one scalar value expression."
			)
		}
		const needle = ops[1]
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
		const values = (ops[0] as DbCollection).snapshot()
		if (values.length === 0) return literal(false)
		const nonNull = values.filter((x) => x !== null)
		const hasNull = values.length !== nonNull.length
		const inList =
			nonNull.length === 0
				? null
				: { $in: [lowerValue(needle, ctx), nonNull.map((x) => ({ $literal: x }))] }
		const nullArm = hasNull ? { $eq: [lowerValue(needle, ctx), literal(null)] } : null
		if (inList && nullArm) return { $or: [inList, nullArm] }
		return (inList ?? nullArm) as unknown
	}
	throw new Error(`Unsupported expression for MongoDB: '${op}'. Materialize with toArray() first.`)
}

/** Build a `$cond` operator object without a literal `then:` key (biome `noThenProperty`). */
export function condOp(
	condition: unknown,
	thenBranch: unknown,
	elseBranch: unknown
): Record<string, unknown> {
	return {
		$cond: { if: condition, ['then' as string]: thenBranch, else: elseBranch } as Record<
			string,
			unknown
		>,
	}
}
