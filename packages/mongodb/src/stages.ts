// Ordered pipeline stage builders: filter / projection / sort / window.
//
// Stages emit in logical composition order; filters are never moved ahead
// of a window for optimization. Flat object/scalar projections use
// generated internal fields plus a decoder and explicitly suppress `_id`
// unless the projection selects it. Null ordering is null-first ascending,
// null-last descending; collation is simple/binary for the baseline.
import { DbObject, type DbValue } from '@linq.ts/core/provide'
import { type LowerContext, lowerValue } from './expr'

/** Rewrite `$path` refs in a lowered expr to normalized `__n_*` refs. */
export function rewriteToNormalized(expr: unknown, paths: string[]): unknown {
	if (typeof expr === 'string' && expr.startsWith('$') && !expr.startsWith('$$')) {
		const tail = expr.slice(1)
		if (paths.includes(tail)) return `$__n_${tail.replace(/[^A-Za-z0-9_]/g, '_')}`
		return expr
	}
	if (Array.isArray(expr)) return expr.map((e) => rewriteToNormalized(e, paths))
	if (expr !== null && typeof expr === 'object') {
		const out: Record<string, unknown> = {}
		for (const [k, v] of Object.entries(expr as Record<string, unknown>))
			out[k] = rewriteToNormalized(v, paths)
		return out
	}
	return expr
}
export function matchStage(cond: unknown): Record<string, unknown> {
	return { $match: { $expr: cond } }
}
let projCounter = 0
/** Build `$project` + decoder for a flat object projection. */
export function projectStage(
	shape: DbObject<unknown>,
	ctx: LowerContext,
	normalized: string[]
): {
	stage: Record<string, unknown>
	decode: (doc: Record<string, unknown>) => Record<string, unknown>
	/** Lowered `$` reference carrying one projected alias server-side. */
	internalOf: (alias: string) => string
} {
	const project: Record<string, unknown> = { _id: 0 }
	const fields: { alias: string; internal: string }[] = []
	let explicitId = false
	for (const [alias, value] of Object.entries(shape.properties)) {
		if (alias === '_id') explicitId = true
		if (value instanceof DbObject) {
			throw new Error(
				`Unsupported MongoDB projection '${alias}': nested objects are not supported; project flat scalar fields.`
			)
		}
		const lowered = rewriteToNormalized(lowerValue(value as DbValue, ctx), normalized)
		const internal = `__p_${projCounter++}_${alias.replace(/[^A-Za-z0-9_]/g, '_')}`
		project[internal] = lowered
		fields.push({ alias, internal })
	}
	if (explicitId) project._id = 1
	const internalOf = (alias: string): string => {
		const found = fields.find((f) => f.alias === alias)
		if (!found) throw new Error(`MongoDB projection has no alias '${alias}'.`)
		return found.internal
	}
	const decode = ((doc: Record<string, unknown>): Record<string, unknown> => {
		const out: Record<string, unknown> = {}
		for (const f of fields) out[f.alias] = (doc as Record<string, unknown>)[f.internal]
		if (explicitId) out._id = (doc as Record<string, unknown>)._id
		return out
	}) as ((doc: Record<string, unknown>) => Record<string, unknown>) & { __select?: boolean }
	decode.__select = true
	return { stage: { $project: project }, decode, internalOf }
}
/** Build `$project` + decoder for a scalar projection (unwrapped values). */
export function scalarProjectStage(
	node: DbValue,
	ctx: LowerContext,
	normalized: string[]
): {
	stage: Record<string, unknown>
	decode: (doc: Record<string, unknown>) => unknown
	internal: string
} {
	if (node instanceof DbObject)
		throw new Error('DbObject cannot be compiled to a scalar MongoDB expression.')
	const lowered = rewriteToNormalized(lowerValue(node, ctx), normalized)
	const internal = `__v_${projCounter++}`
	const decode = ((doc) => (doc as Record<string, unknown>)[internal]) as ((
		doc: Record<string, unknown>
	) => unknown) & { __select?: boolean }
	decode.__select = true
	return {
		stage: { $project: { _id: 0, [internal]: lowered } },
		decode,
		internal,
	}
}
/** Sort stage for one key; evaluated refs resolve to normalized fields. */
export function sortStage(specs: { expr: unknown; direction: 1 | -1 }[]): Record<string, unknown> {
	const sort: Record<string, unknown> = {}
	for (const s of specs) {
		if (typeof s.expr === 'string' && s.expr.startsWith('$')) sort[s.expr.slice(1)] = s.direction
		else
			throw new Error(
				'MongoDB orderBy() supports declared scalar field keys: computed expressions need a select() first.'
			)
	}
	return { $sort: sort }
}
