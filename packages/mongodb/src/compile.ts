// Pipeline compilation: ordered stage emission with guards + inspection.
import { DbAtom, DbObject, DbOperator, type DbValue, DbVariable } from '@linq.ts/core/provide'
import { assertDeclaredPaths, collectFieldPaths, type LowerContext, lowerValue } from './expr'
import { accumulator, splitGroupResult, substituteGroupKey } from './group'
import { guardStage, normalizationStage } from './guards'
import type { PipelineOp } from './pipeline'
import { lookupField } from './schema'
import {
	matchStage,
	projectStage,
	rewriteToNormalized,
	scalarProjectStage,
	sortStage,
} from './stages'

export interface CompiledPipeline {
	stages: Record<string, unknown>[]
	decoders: ((doc: Record<string, unknown>) => unknown)[]
	scalarMode: boolean
	participating: string[]
	plan: { collection: string; stages: Record<string, unknown>[] }
}
export interface CompileInput {
	collection: string
	schema: Record<string, { kind: 'number' | 'string' | 'boolean'; nullable?: boolean }> | undefined
	ops: PipelineOp[]
}
/** All evaluated raw collection paths touched by composed operators.
 *
 * Scope-aware: once a select/join/groupBy reshapes the server row, later bare
 * references name already-materialized fields (projection internals, join
 * aliases, group aliases) and need no normalization or guard — only raw
 * collection paths do. Join inner-key tails are excluded: they evaluate
 * inside the inner sub-pipeline, which normalizes itself on recursion.
 */
export function participatingPaths(ops: PipelineOp[]): string[] {
	const out = new Set<string>()
	let projected: Set<string> | null = null
	const grabRaw = (n: DbValue | DbObject<unknown>): void => {
		for (const p of collectBareFieldRefs(n)) {
			if (projected?.has(p)) continue
			out.add(p)
		}
	}
	for (const op of ops) {
		if (op.kind === 'where') grabRaw(op.parsed)
		else if (op.kind === 'select' || op.kind === 'selectScalar') grabRaw(op.parsed)
		else if (op.kind === 'order') for (const o of op.orders) grabRaw(o.selector)
		else if (op.kind === 'join') {
			const tail = scopedKeyTail(op.outerKey, 'outer')
			if (tail !== null && (projected === null || !projected.has(tail))) out.add(tail)
			projected = new Set(Object.keys(op.result.properties))
		} else if (op.kind === 'groupBy') {
			grabRaw(op.key)
			grabRaw(op.result)
			if (op.having) {
				for (const p of collectFieldPaths(op.having)) {
					if (!p.startsWith('__')) out.add(p)
				}
			}
			const { aggregates, plain } = splitGroupResult(op.result)
			projected = new Set(aliasesOf(aggregates, plain))
		}
		if (op.kind === 'select' && op.parsed instanceof DbObject) {
			projected = new Set(Object.keys(op.parsed.properties))
		} else if (op.kind === 'selectScalar') {
			projected = new Set()
		}
	}
	return [...out].filter((p) => p !== '_id')
}
/** Bare (non-scoped, non-aggregate-sentinel) variable refs in one operator. */
function collectBareFieldRefs(node: DbValue | DbObject<unknown>): string[] {
	const out: string[] = []
	const visit = (n: DbValue | DbObject<unknown>): void => {
		if (n instanceof DbVariable) {
			if (!n.name.startsWith('__')) out.push(n.name)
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
function ctxFor(
	input: CompileInput,
	scope?: Record<string, string>,
	describe?: string
): LowerContext {
	return { collection: input.collection, schema: input.schema, scope, describe }
}
/**
 * Track the row shape visible to operators after each stage so later
 * expressions resolve against what the server actually carries: after a
 * `select()` only aliases survive, after a `selectScalar()` nothing
 * addressable survives, after a `join()` only the decoded join aliases
 * survive (plus nothing else server-side: later ops are in-memory), after a
 * `groupBy()` only the result aliases survive.
 */
interface ShapeState {
	/** Map from lambda-visible field name to lowered `$`-reference. */
	scope: Record<string, string> | undefined
	/** Aliases asserted during validation (used for readable errors). */
	aliases: string[] | null
}
/** Push a single-column `select()` onto the running shape state. */
function applySelectShape(
	shape: ShapeState,
	parsed: DbObject<unknown>,
	internalOf: (alias: string) => string
): void {
	shape.scope = {}
	for (const alias of Object.keys(parsed.properties)) {
		;(shape.scope as Record<string, string>)[alias] = `$${internalOf(alias)}`
	}
	shape.aliases = Object.keys(parsed.properties)
}
/** After a scalar projection no field reference can compile. */
function applyScalarShape(shape: ShapeState): void {
	shape.scope = {}
	shape.aliases = []
}
/** After a join only decoded result aliases survive; later ops decode locally. */
function applyJoinShape(shape: ShapeState, result: DbObject<unknown>): void {
	shape.scope = {}
	for (const alias of Object.keys(result.properties)) {
		;(shape.scope as Record<string, string>)[alias] = `$__joined.${alias}`
	}
	shape.aliases = Object.keys(result.properties)
}
/** After a groupBy only the result aliases survive (`__key` is rewritten). */
function applyGroupShape(shape: ShapeState, aliases: string[]): void {
	shape.scope = {}
	for (const alias of aliases) {
		;(shape.scope as Record<string, string>)[alias] = `$${alias}`
	}
	shape.aliases = aliases
}
/**
 * Reject references to names outside the projected/join/group shape with the
 * same declared-schema message as undeclared paths, so users declare (or
 * project) the field instead of guessing.
 */
function assertInShape(
	node: DbValue | DbObject<unknown>,
	ctxForShape: LowerContext,
	shape: ShapeState,
	opKind: string
): void {
	if (shape.aliases === null) {
		assertDeclaredPaths(node, ctxForShape)
		return
	}
	for (const bare of collectBareFieldRefs(node)) {
		if (!bare.startsWith('__') && !(bare in (shape.scope ?? {}))) {
			throw new Error(
				`MongoDB field '${bare}' is not in the projected row after ${opKind}: project it in the preceding select/join/group result first.`
			)
		}
	}
	assertDeclaredPaths(node, ctxForShape)
}
/** Compile ordered ops to aggregation stages with scalar guards. */
export function compilePipeline(input: CompileInput): CompiledPipeline {
	const shape: ShapeState = { scope: undefined, aliases: null }
	const paths = participatingPaths(input.ops)
	const baseCtx = ctxFor(input, undefined, 'query')
	for (const op of input.ops) {
		const ctx = shape.scope ? ctxFor(input, shape.scope, op.kind) : baseCtx
		if (op.kind === 'where') assertInShape(op.parsed, ctx, shape, 'where')
		else if (op.kind === 'select' || op.kind === 'selectScalar')
			assertInShape(op.parsed, ctx, shape, op.kind)
		else if (op.kind === 'order')
			for (const o of op.orders) assertInShape(o.selector, ctx, shape, 'order')
		else if (op.kind === 'join') {
			assertInShape(op.outerKey, ctx, shape, 'join')
			assertDeclaredPaths(op.innerKey, ctxFor(input, undefined, 'join key'))
		} else if (op.kind === 'groupBy') {
			assertInShape(op.key, ctx, shape, 'groupBy')
			assertInShape(op.result, ctx, shape, 'groupBy')
			if (op.having) assertDeclaredPaths(op.having, ctxFor(input, undefined, 'HAVING'))
		}
		if (op.kind === 'select' && op.parsed instanceof DbObject) {
			applySelectShape(shape, op.parsed, (alias) => `__p_${alias}`)
		} else if (op.kind === 'selectScalar') {
			applyScalarShape(shape)
		} else if (op.kind === 'join') {
			applyJoinShape(shape, op.result)
		} else if (op.kind === 'groupBy') {
			const { aggregates, plain } = splitGroupResult(op.result)
			applyGroupShape(shape, aliasesOf(aggregates, plain))
		}
	}
	const stages: Record<string, unknown>[] = []
	const decoders: ((doc: Record<string, unknown>) => unknown)[] = []
	let scalarMode = false
	if (paths.length > 0) {
		const norm = normalizationStage(paths)
		if (Object.keys((norm as { $addFields: Record<string, unknown> }).$addFields).length > 0)
			stages.push(norm)
		const g = guardStage(paths, input.schema, input.collection)
		if (g) stages.push(g)
	}
	const normPaths = paths
	const emitShape: ShapeState = { scope: undefined, aliases: null }
	for (const op of input.ops) {
		if (op.kind === 'where') {
			const lowered = rewriteToNormalized(
				lowerValue(op.parsed, ctxFor(input, emitShape.scope, 'where')),
				normPaths
			)
			stages.push(matchStage(lowered))
		} else if (op.kind === 'select') {
			const ctx = ctxFor(input, emitShape.scope, 'select')
			const { stage, decode, internalOf } = projectStage(op.parsed, ctx, normPaths)
			applySelectShape(emitShape, op.parsed, internalOf)
			stages.push(stage)
			dropStaleSelectDecoders(decoders)
			decoders.push(decode)
		} else if (op.kind === 'selectScalar') {
			const ctx = ctxFor(input, emitShape.scope, 'selectScalar')
			const { stage, decode } = scalarProjectStage(op.parsed, ctx, normPaths)
			applyScalarShape(emitShape)
			stages.push(stage)
			dropStaleSelectDecoders(decoders)
			decoders.push(decode)
			scalarMode = true
		} else if (op.kind === 'order') {
			const specs = op.orders.map((o) => {
				if (!(o.selector instanceof DbVariable) || o.selector.name.startsWith('__')) {
					throw new Error(
						'MongoDB orderBy() supports declared scalar field keys: computed expressions need a select() first.'
					)
				}
				const lowered = rewriteToNormalized(
					lowerValue(o.selector, ctxFor(input, emitShape.scope, 'order')),
					normPaths
				)
				if (typeof lowered !== 'string') {
					throw new Error(
						'MongoDB orderBy() supports declared scalar field keys: computed expressions need a select() first.'
					)
				}
				return { expr: lowered as string, direction: (o.direction === 'asc' ? 1 : -1) as 1 | -1 }
			})
			stages.push(sortStage(specs))
		} else if (op.kind === 'skip') {
			stages.push({ $skip: op.n })
		} else if (op.kind === 'take') {
			stages.push({ $limit: op.n })
		} else if (op.kind === 'join') {
			stages.push(...compileJoin(op, input, normPaths, emitShape.scope))
			applyJoinShape(emitShape, op.result)
			dropStaleSelectDecoders(decoders)
			const joinDecode = decodeJoin(op, emitShape.scope)
			decoders.push(joinDecode)
		} else if (op.kind === 'groupBy') {
			const compiled = compileGroup(op, input, normPaths, emitShape.scope)
			applyGroupShape(emitShape, compiled.aliases)
			stages.push(...compiled.stages)
			dropStaleSelectDecoders(decoders)
			decoders.push(compiled.decode)
		}
	}
	return {
		stages,
		decoders,
		scalarMode,
		participating: paths,
		plan: { collection: input.collection, stages: structuredClone(stages) },
	}
}
/**
 * Chained selects each emit a `$project` that only carries that select's
 * internals forward: an earlier projection decoder would read fields the
 * server row no longer has. Drop trailing projection-group decoders whenever
 * a new reshape stage lands (join/group push their own replacement).
 */
function dropStaleSelectDecoders(decoders: ((doc: Record<string, unknown>) => unknown)[]): void {
	while (decoders.length > 0) {
		const last = decoders[decoders.length - 1] as { __select?: boolean } | undefined
		if (last !== undefined && last !== null && last.__select === true) decoders.pop()
		else break
	}
}
function compileJoin(
	op: Extract<PipelineOp, { kind: 'join' }>,
	input: CompileInput,
	normPaths: string[],
	outerScope?: Record<string, string>
): Record<string, unknown>[] {
	const inner = op.inner() as unknown as {
		__ops?: PipelineOp[]
		__collection?: unknown
		__schema?: CompileInput['schema']
		__inner?: { __ops: PipelineOp[]; __collection: string; __schema: CompileInput['schema'] }
	}
	const resolved = inner.__inner ?? inner
	if (
		!resolved ||
		typeof resolved !== 'object' ||
		!Array.isArray(resolved.__ops) ||
		typeof resolved.__collection !== 'string'
	) {
		throw new Error(
			'MongoDB join() of in-memory rows is not supported: pass a MongoDB queryable from the same database.'
		)
	}
	const outerKeyVar = op.outerKey
	const innerKeyVar = op.innerKey
	const outerPath = scopedKeyTail(outerKeyVar, 'outer')
	const innerPath = scopedKeyTail(innerKeyVar, 'inner')
	if (!outerPath || !innerPath) {
		throw new Error(
			'MongoDB join() supports scalar-column equality keys: pass plain field selectors.'
		)
	}
	const outerDecl = lookupField(input.schema, outerPath)
	const innerDecl = lookupField(resolved.__schema, innerPath)
	if (!outerDecl || !innerDecl) {
		throw new Error(
			'MongoDB join() requires declared scalar schemas on both sides for the join keys.'
		)
	}
	const innerCompiled = compilePipeline({
		collection: resolved.__collection,
		schema: resolved.__schema,
		ops: resolved.__ops,
	})
	const outerNormRaw = normPaths.includes(outerPath)
		? `$__n_${outerPath.replace(/[^A-Za-z0-9_]/g, '_')}`
		: `$${outerPath}`
	const innerScoped = `$${innerPath}`
	// After a select() the outer key lives in the projection internals:
	// resolve visible aliases through the scope when present.
	const outerNorm = outerScope?.[outerPath] ?? outerNormRaw
	const innerPipeline: Record<string, unknown>[] = [
		...innerCompiled.stages,
		{ $match: { $expr: { $eq: [innerScoped, '$$outerKey'] } } },
	]
	if (op.mode === 'left') {
		return [
			{
				$lookup: {
					from: resolved.__collection,
					let: { outerKey: outerNorm },
					pipeline: innerPipeline,
					as: '__joined',
				},
			},
			{ $unwind: { path: '$__joined', preserveNullAndEmptyArrays: true } },
		]
	}
	// Inner joins flatten matches server-side: a bare $lookup leaves the match
	// array nested, so later $skip/$limit/$group count and paginate outer
	// documents instead of joined rows. Decoding fans the unwound object back
	// into one row per match.
	return [
		{
			$lookup: {
				from: resolved.__collection,
				let: { outerKey: outerNorm },
				pipeline: innerPipeline,
				as: '__joined',
			},
		},
		{ $unwind: '$__joined' },
	]
}
/** Flatten `{ expr: <accumulator> }` to the accumulator (fake reads `$group` aliases directly). */
function flattenAccumulatorAlias(_alias: string, acc: unknown): unknown {
	const rec = acc as { expr?: unknown } | null
	if (rec !== null && typeof rec === 'object' && 'expr' in rec && Object.keys(rec).length === 1) {
		return (rec as { expr: unknown }).expr
	}
	return acc
}
/** Unwrap a scoped join key (`__outer.dept`) to its column, else null. */
function scopedKeyTail(v: DbValue, side: 'outer' | 'inner'): string | null {
	if (!(v instanceof DbVariable)) return null
	const prefix = side === 'outer' ? '__outer.' : '__inner.'
	if (!v.name.startsWith(prefix)) return null
	const tail = v.name.slice(prefix.length)
	if (!tail || tail.includes('__') || tail.includes('.')) return null
	return tail
}
function decodeJoin(
	op: Extract<PipelineOp, { kind: 'join' }>,
	outerScope?: Record<string, string>
): (doc: Record<string, unknown>) => unknown {
	const shape = op.result
	const mode = op.mode
	const projectOne = (
		joined: Record<string, unknown> | null,
		doc: Record<string, unknown>
	): Record<string, unknown> => {
		const outRow: Record<string, unknown> = {}
		for (const [alias, value] of Object.entries(shape.properties)) {
			outRow[alias] = projectJoinValue(value as DbValue, doc, joined, outerScope)
		}
		return outRow
	}
	const decode = ((doc: Record<string, unknown>): unknown => {
		const rawJoined = doc.__joined as
			| Record<string, unknown>[]
			| Record<string, unknown>
			| null
			| undefined
		if (rawJoined === null || rawJoined === undefined) {
			if (mode === 'left') return [projectOne(null, doc)]
			return []
		}
		if (!Array.isArray(rawJoined)) return [projectOne(rawJoined, doc)]
		const rows = rawJoined as Record<string, unknown>[]
		const out: unknown[] = []
		if (rows.length === 0) {
			if (mode === 'left') out.push(projectOne(null, doc))
			return out
		}
		for (const j of rows) out.push(projectOne(j, doc))
		return out
	}) as ((doc: Record<string, unknown>) => unknown) & { __join?: boolean }
	;(decode as { __join?: boolean }).__join = true
	return decode
}
function projectJoinValue(
	value: DbValue,
	outer: Record<string, unknown>,
	inner: Record<string, unknown> | null,
	outerScope?: Record<string, string>
): unknown {
	if (value instanceof DbVariable) {
		const nm = value.name
		if (nm.startsWith('__outer.')) {
			if (outerScope?.[nm.slice(8)] !== undefined) {
				const ref = outerScope[nm.slice(8)]
				return readDocPath(outer, ref.slice(1))
			}
			return readOuterPath(outer, nm.slice(8))
		}
		if (nm.startsWith('__inner.')) return inner == null ? null : readInnerPath(inner, nm.slice(8))
		if (outerScope?.[nm] !== undefined) {
			const ref = outerScope[nm]
			return readDocPath(outer, ref.slice(1))
		}
		return readOuterPath(outer, nm)
	}
	if (value instanceof DbObject) {
		const out: Record<string, unknown> = {}
		for (const [k, v] of Object.entries(value.properties))
			out[k] = projectJoinValue(v as DbValue, outer, inner, outerScope)
		return out
	}
	return evalScopedOperator(value as DbValue, outer, inner, outerScope)
}
function readOuterPath(doc: Record<string, unknown>, path: string): unknown {
	const normKey = `__n_${path.replace(/[^A-Za-z0-9_]/g, '_')}`
	if (normKey in doc) return (doc as Record<string, unknown>)[normKey] ?? null
	return readDocPath(doc, path)
}
function readInnerPath(doc: Record<string, unknown>, path: string): unknown {
	const normKey = `__n_${path.replace(/[^A-Za-z0-9_]/g, '_')}`
	if (normKey in doc) return (doc as Record<string, unknown>)[normKey] ?? null
	const v = readDocPath(doc, path)
	return v === undefined ? null : v
}
function readDocPath(doc: Record<string, unknown>, path: string): unknown {
	let cur: unknown = doc
	for (const part of path.split('.')) {
		if (cur === null || cur === undefined) return cur === null ? null : undefined
		if (typeof cur !== 'object') return undefined
		cur = (cur as Record<string, unknown>)[part]
	}
	return cur === undefined ? null : cur
}
function evalScopedOperator(
	node: DbValue,
	outer: Record<string, unknown>,
	inner: Record<string, unknown> | null,
	outerScope?: Record<string, string>
): unknown {
	if (node instanceof DbAtom) return node.value
	if (node instanceof DbOperator) {
		const ops = node.operands as DbValue[]
		const lowered = ops.map((o) => {
			if (o instanceof DbObject)
				throw new Error('Unsupported MongoDB join projection: project flat outer/inner columns.')
			return scopedOperand(o as DbValue, outer, inner, outerScope)
		})
		return evalScopedOp(node.operator, lowered)
	}
	throw new Error('Unsupported MongoDB join projection: project flat outer/inner columns.')
}
function scopedOperand(
	node: DbValue,
	outer: Record<string, unknown>,
	inner: Record<string, unknown> | null,
	outerScope?: Record<string, string>
): unknown {
	if (node instanceof DbAtom) return node.value
	if (node instanceof DbVariable) return projectJoinValue(node, outer, inner, outerScope)
	if (node instanceof DbOperator) {
		const ops = node.operands as DbValue[]
		return evalScopedOp(
			node.operator,
			ops.map((o) => {
				if (o instanceof DbObject)
					throw new Error('Unsupported MongoDB join projection: project flat outer/inner columns.')
				return scopedOperand(o as DbValue, outer, inner, outerScope)
			})
		)
	}
	throw new Error('Unsupported MongoDB join projection: project flat outer/inner columns.')
}
function evalScopedOp(op: string, vals: unknown[]): unknown {
	switch (op) {
		case '??':
			return vals[0] ?? vals[1]
		case '?:':
			return vals[0] ? vals[1] : vals[2]
		case '=':
			return vals[0] === vals[1]
		case '!=':
			return vals[0] !== vals[1]
		case '+':
			return typeof vals[0] === 'string' || typeof vals[1] === 'string'
				? String(vals[0]) + String(vals[1])
				: (vals[0] as number) + (vals[1] as number)
		default:
			throw new Error('Unsupported MongoDB join projection: project flat outer/inner columns.')
	}
}
function compileGroup(
	op: Extract<PipelineOp, { kind: 'groupBy' }>,
	input: CompileInput,
	normPaths: string[],
	groupScope?: Record<string, string>
): {
	stages: Record<string, unknown>[]
	decode: (doc: Record<string, unknown>) => unknown
	aggregates: { alias: string }[]
	plain: { alias: string }[]
	aliases: string[]
} {
	const ctx = ctxFor(input, groupScope, 'groupBy')
	const keyLowered = rewriteToNormalized(lowerValue(op.key, ctx), normPaths)
	const { aggregates, plain } = splitGroupResult(op.result)
	const groupStage: Record<string, unknown> = { _id: keyLowered }
	const keyIsColumn = op.key instanceof DbVariable && !op.key.name.startsWith('__')
	const keyColumn = keyIsColumn ? (op.key as DbVariable).name : null
	const plainProject: Record<string, unknown> = {}
	for (const agg of aggregates) {
		const acc = accumulator(agg, ctx, normPaths).expr
		groupStage[agg.alias] = flattenAccumulatorAlias(agg.alias, acc)
	}
	for (const p of plain) {
		if (
			p.value instanceof DbVariable &&
			(p.value.name === '__key' || p.value.name.startsWith('__key.'))
		) {
			const nm = (p.value as DbVariable).name
			if (nm !== '__key') {
				const col = nm.slice('__key.'.length)
				if (col !== keyColumn) {
					throw new Error(
						`Unsupported MongoDB group key reference '${col}': the key is ${keyColumn === null ? 'an expression' : `column '${keyColumn}'`}.`
					)
				}
			}
			plainProject[p.alias] = '$_id'
			continue
		}
		const sub = substituteGroupKey(p.value, '$_id', ctx)
		if (sub) {
			plainProject[p.alias] = sub
			continue
		}
		throw new Error(
			`Unsupported MongoDB groupBy projection '${p.alias}': only the key, key-derived expressions, and entries.count/sum/avg/min/max are supported.`
		)
	}
	const stages: Record<string, unknown>[] = [{ $group: groupStage }]
	if (Object.keys(plainProject).length > 0) {
		const proj: Record<string, unknown> = { _id: 0 }
		for (const a of aliasesOf(aggregates, plain)) {
			if (a in plainProject) proj[a] = plainProject[a]
			else proj[a] = `$${a}`
		}
		stages.push({ $project: proj })
	}
	if (op.having) {
		const lowered = lowerHaving(op.having, groupStage)
		stages.push({ $match: { $expr: lowered } })
	}
	const aliases = aliasesOf(aggregates, plain)
	const decode = (doc: Record<string, unknown>): unknown => {
		const out: Record<string, unknown> = {}
		for (const a of aliases) out[a] = (doc as Record<string, unknown>)[a]
		return out
	}
	return { stages, decode, aggregates, plain, aliases }
}
/** Aggregate + plain aliases in projection order. */
function aliasesOf(aggregates: { alias: string }[], plain: { alias: string }[]): string[] {
	return [...aggregates.map((a) => a.alias), ...plain.map((p) => p.alias)]
}
function lowerHaving(node: DbValue, groupStage: Record<string, unknown>): unknown {
	const groupAliases = Object.keys(groupStage).filter((k) => k !== '_id')
	const fakeSchema: Record<string, { kind: 'number' | 'string' | 'boolean' }> = {
		_id: { kind: 'number' },
	}
	for (const a of groupAliases) fakeSchema[a] = { kind: 'number' }
	return lowerHavingExpr(node, groupStage, fakeSchema)
}
function lowerHavingExpr(
	node: DbValue,
	groupStage: Record<string, unknown>,
	schema: Record<string, { kind: 'number' | 'string' | 'boolean' }>
): unknown {
	if (node instanceof DbVariable) {
		if (node.name === '__key' || node.name.startsWith('__key.')) return '$_id'
		return fieldRefHaving(node.name, schema)
	}
	if (node instanceof DbAtom) return { $literal: node.value }
	if (node instanceof DbOperator) {
		const op = node.operator
		const ops = node.operands as DbValue[]
		if (['__count', '__sum', '__avg', '__min', '__max'].includes(op)) {
			const alias = aliasForAggregate(op, ops.length === 0 ? null : ops[0], groupStage)
			return `$${alias}`
		}
		const loweredOperands = ops.map((o) =>
			o instanceof DbObject ? o : lowerHavingExpr(o, groupStage, schema)
		)
		return lowerHavingOp(op, loweredOperands)
	}
	throw new Error('Unsupported MongoDB HAVING expression.')
}
function fieldRefHaving(
	name: string,
	schema: Record<string, { kind: 'number' | 'string' | 'boolean' }>
): string {
	if (!(name in schema)) {
		throw new Error(
			`Unsupported MongoDB HAVING reference '${name}': project it in the group result first.`
		)
	}
	return `$${name}`
}
function aliasForAggregate(
	op: string,
	_arg: DbValue | null,
	groupStage: Record<string, unknown>
): string {
	void _arg
	const keys = Object.keys(groupStage).filter((k) => k !== '_id')
	if (keys.length === 1) return keys[0]
	const countAlias = keys.find((k) => {
		const acc = groupStage[k] as { $sum?: unknown } | number | undefined
		return typeof acc === 'object' && acc !== null && (acc as { $sum?: unknown }).$sum === 1
	})
	if (op === '__count' && countAlias) return countAlias
	throw new Error(
		`Unsupported MongoDB HAVING: group aggregate '${op}' is ambiguous with multiple projected aggregates; project one aggregate.`
	)
}
function lowerHavingOp(op: string, loweredOperands: unknown[]): unknown {
	const one = (i: number): unknown => loweredOperands[i]
	const cmp: Record<string, string> = {
		'=': '$eq',
		'!=': '$ne',
		'<': '$lt',
		'>': '$gt',
		'<=': '$lte',
		'>=': '$gte',
	}
	if (op in cmp) return { [cmp[op]]: [one(0), one(1)] }
	if (op === '&&') return { $and: loweredOperands }
	if (op === '||') return { $or: loweredOperands }
	if (op === '!') return { $not: [one(0)] }
	throw new Error(`Unsupported MongoDB HAVING operator '${op}'.`)
}

export { wrapGuardError } from './guards'
