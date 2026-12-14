// Grouped aggregates ($group + post-group HAVING) and terminal aggregates.
import { DbObject, DbOperator, type DbValue, DbVariable } from '@linq.ts/core/provide'
import { condOp, type LowerContext, lowerValue } from './expr'
import { rewriteToNormalized } from './stages'

export interface GroupAggregate {
	alias: string
	op: '__count' | '__sum' | '__avg' | '__min' | '__max'
	arg: DbValue | null
	filters: DbValue[]
}
/** Split a group result shape into aggregates + plain projections. */
export function splitGroupResult(shape: DbObject<unknown>): {
	aggregates: GroupAggregate[]
	plain: { alias: string; value: DbValue }[]
} {
	const aggregates: GroupAggregate[] = []
	const plain: { alias: string; value: DbValue }[] = []
	for (const [alias, value] of Object.entries(shape.properties)) {
		if (
			value instanceof DbOperator &&
			['__count', '__sum', '__avg', '__min', '__max'].includes(value.operator)
		) {
			const filters = (value as unknown as { aggFilters?: DbValue[] }).aggFilters ?? []
			const arg = value.operands.length === 0 ? null : (value.operands[0] as DbValue)
			if (value.operator !== '__count' && arg === null) {
				throw new Error(
					`Group aggregate '${value.operator}' requires exactly one selector argument`
				)
			}
			aggregates.push({ alias, op: value.operator as GroupAggregate['op'], arg, filters })
			continue
		}
		if (
			value instanceof DbVariable &&
			(value.name === '__key' || value.name.startsWith('__key.'))
		) {
			plain.push({ alias, value: value as DbValue })
			continue
		}
		if (value instanceof DbObject) {
			throw new Error(
				`Unsupported MongoDB groupBy projection '${alias}': only the key, key-derived expressions, and entries.count/sum/avg/min/max are supported.`
			)
		}
		// Key-derived expressions (DbOperator/DbAtom referencing __key).
		plain.push({ alias, value: value as DbValue })
	}
	return { aggregates, plain }
}
function condAnd(exprs: unknown[]): unknown {
	if (exprs.length === 1) return exprs[0]
	return { $and: exprs }
}
/** `$group` accumulator for one aggregate (filters via conditional cases). */
export function accumulator(
	agg: GroupAggregate,
	ctx: LowerContext,
	normalized: string[]
): { expr: unknown } {
	const filters = agg.filters.map((f) => rewriteToNormalized(lowerValue(f, ctx), normalized))
	const cond = filters.length > 0 ? condAnd(filters) : null
	if (agg.op === '__count' && agg.arg === null) {
		if (!cond) return { expr: { $sum: 1 } }
		return { expr: { $sum: condOp(cond, 1, 0) } }
	}
	const inner = rewriteToNormalized(lowerValue(agg.arg as DbValue, ctx), normalized)
	if (!cond) {
		const ops: Record<string, unknown> = {
			__sum: { $sum: inner },
			__avg: { $avg: inner },
			__min: { $min: inner },
			__max: { $max: inner },
		}
		return { expr: ops[agg.op] }
	}
	const target = condOp(cond, inner, null)
	const ops: Record<string, unknown> = {
		__sum: { $sum: target },
		__avg: { $avg: target },
		__min: { $min: target },
		__max: { $max: target },
	}
	return { expr: ops[agg.op] }
}
/** Rewrite `__key` refs in a key-derived expression to the group key expr. */
export function substituteGroupKey(
	node: DbValue,
	keyExpr: unknown,
	ctx: LowerContext
): unknown | null {
	if (node instanceof DbVariable) return node.name === '__key' ? keyExpr : null
	if (node instanceof DbOperator) {
		let touched = false
		const parts = (node.operands as DbValue[]).map((o) => {
			if (o instanceof DbObject)
				throw new Error('DbObject cannot be compiled to a scalar MongoDB expression.')
			const sub = substituteGroupKey(o as DbValue, keyExpr, ctx)
			if (sub) {
				touched = true
				return sub
			}
			return lowerValue(o as DbValue, ctx)
		})
		if (!touched) return null
		return rebuildOperator(node.operator, parts)
	}
	return null
}
function rebuildOperator(op: string, parts: unknown[]): unknown {
	const one = (i: number): unknown => parts[i]
	const cmp: Record<string, string> = {
		'=': '$eq',
		'!=': '$ne',
		'<': '$lt',
		'>': '$gt',
		'<=': '$lte',
		'>=': '$gte',
	}
	if (op in cmp) return { [cmp[op]]: [one(0), one(1)] }
	if (op === '&&') return { $and: parts }
	if (op === '||') return { $or: parts }
	if (op === '!') return { $not: [one(0)] }
	const arith: Record<string, string> = {
		'+': '$add',
		'-': '$subtract',
		'*': '$multiply',
		'/': '$divide',
		'%': '$mod',
	}
	if (op in arith) return { [arith[op]]: [one(0), one(1)] }
	if (op === '??') return { $ifNull: [one(0), one(1)] }
	if (op === '?:') return condOp(one(0), one(1), one(2))
	if (op === 'concat') return { $concat: parts }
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
	if (op in unary) return { [unary[op]]: one(0) }
	throw new Error(`Unsupported MongoDB group key expression '${op}'.`)
}
