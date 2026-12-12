/**
 * Desugar a parsed `lq` template to existing `Queryable` method calls.
 *
 * Design (per design.md):
 *  - fragment reuse via lambda wrapping: each `Expr` becomes
 *    `new Function('u', 'return (<frag>)')` over the *rewritten* fragment
 *    and is fed to the existing parse entry points
 *    (`parsePredicate` / `parseScalarLambda` / `parseObject` /
 *    `parseJoinResult` / `parseGroupResult` / `parseGroupJoinResult` /
 *    `parseValue(scope)`), so no new expression compiler exists;
 *  - value placeholders lower to inline JSON literals (primitives only) —
 *    array execution closes over the value, and the Knex engine emits them
 *    as `?` bindings (never interpolated identifiers), satisfying the
 *    provider-knex "never interpolate values" rule;
 *  - binding-time arity checks reject whole-lambda/object placeholders so
 *    non-primitive values fail explicitly instead of silently changing SQL.
 */

import {
	type ATable,
	assertReadableQueryable,
	collectEmitFeatures,
	from as coreFrom,
	featureForWriteKind,
	isTable,
	isWriteOnlyQueryable,
	type LqEmitOpKind,
	type MemFeatureId,
	MemStore,
	type PendingWriteOptions,
	type Queryable,
	type Queryable as QueryableShape,
	type WriteCommandOptions,
	WriteOnlyQueryable,
} from '@linq.ts/core'
import {
	parseBinaryObject,
	parseBinaryPredicate,
	parseGroupJoinResult,
	parseGroupPredicate,
	parseGroupResult,
	parseJoinResult,
	parseObject,
	parsePredicate,
	parseScalarLambda,
	parseValue,
} from '@linq.ts/core/provide'
import { parse } from 'acorn'
import { autoWrapTarget } from './emit-common'
import {
	assertNoDuplicateOutputKeys,
	expandReceiverBody,
	isBareRangeRef,
	LqSyntaxError,
	matchDefaultIfEmpty,
	matchReceiverProjection,
	mergeWriteSourceFrom,
	normalizeSelectFragment,
	parseLqBody,
	sourcePlaceholderIndex,
	splitFromFragment,
	splitGroupFragment,
	splitInsertHeadFragment,
	splitJoinFragment,
	splitLetFragment,
	splitOrderbyKeys,
	splitPlaceholders,
	splitUpdateDeleteHeadFragment,
} from './parser'

function fail(index: number, kind: string, fragment: string, message: string): never {
	throw new LqSyntaxError(
		index,
		kind,
		fragment,
		`lq: clause ${index} (${kind}) ${message}: \`${fragment.trim()}\``
	)
}

function maskStrings(src: string): string {
	const out = src.split('')
	let i = 0
	let quote: string | null = null
	while (i < src.length) {
		const ch = src[i]
		if (quote === null) {
			if (ch === '"' || ch === "'" || ch === '`') {
				quote = ch
				out[i] = ' '
			}
		} else if (quote === '`' && ch === '$' && src[i + 1] === '{') {
			out[i] = ' '
			out[i + 1] = ' '
			let depth = 1
			i += 2
			while (i < src.length && depth > 0) {
				if (src[i] === '{') depth++
				else if (src[i] === '}') depth--
				out[i] = ' '
				i++
			}
			continue
		} else if (ch === '\\') {
			out[i] = ' '
			if (i + 1 < src.length) out[i + 1] = ' '
			i += 2
			continue
		} else if (ch === quote) {
			quote = null
			out[i] = ' '
		} else {
			out[i] = ' '
		}
		i++
	}
	return out.join('')
}

/** Inline marker \0i\0 as a JSON literal (primitives only — see module doc). */
function inlinePlaceholders(
	fragment: string,
	values: unknown[],
	clauseIndex: number,
	kind: string
): string {
	return fragment.replace(/\0(\d+)\0/g, (_m, n) => {
		const v = values[Number(n)]
		if (v === undefined) return 'undefined'
		if (v === null) return 'null'
		const t = typeof v
		if (t === 'number' || t === 'string' || t === 'boolean') return JSON.stringify(v)
		fail(
			clauseIndex,
			kind,
			fragment,
			`placeholder \${${n}} holds a non-primitive value; only number/string/boolean/null/undefined may appear in expression position (pass collections via \`in \${src}\`)`
		)
		throw new Error('unreachable')
	})
}

function collectIdents(fragment: string): string[] {
	try {
		const ast = parse(`(${fragment})`, { ecmaVersion: 2020 })
		const out = new Set<string>()
		const walk = (node: unknown, parent: unknown, bound = new Set<string>()): void => {
			if (node === null || typeof node !== 'object') return
			const n = node as Record<string, unknown>
			const p = parent as Record<string, unknown> | null
			if (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') {
				const locals = new Set(bound)
				for (const param of n.params as { type: string; name: string }[]) {
					if (param.type === 'Identifier') locals.add(param.name)
				}
				walk(n.body, node, locals)
				return
			}
			if (n.type === 'Identifier') {
				// Skip non-computed member properties (`u.age` → only `u` is a variable).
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
				if (!isMemberProp && !isObjKey && !bound.has(n.name as string)) out.add(n.name as string)
			}
			for (const v of Object.values(n)) {
				if (Array.isArray(v)) {
					for (const x of v) walk(x, node, bound)
				} else if (v !== null && typeof v === 'object') walk(v, node, bound)
			}
		}
		walk(ast, null)
		return [...out]
	} catch {
		return []
	}
}

const JS_GLOBALS = new Set([
	'true',
	'false',
	'null',
	'undefined',
	'NaN',
	'Infinity',
	'Math',
	'Number',
	'String',
	'Boolean',
	'Date',
	'JSON',
	'Object',
	'Array',
	'isNaN',
	'isFinite',
	'parseInt',
	'parseFloat',
])

function checkIdents(
	fragment: string,
	rangeVars: ReadonlySet<string>,
	letVars: ReadonlyMap<string, string>,
	extra: ReadonlySet<string>,
	clauseIndex: number,
	kind: string
): void {
	// Value placeholders (`\0N\0`) are runtime-bound expressions, not
	// identifiers: mask them before ident collection AND the acorn parse probe
	// (mirrors checkWriteSelectObject). Free variables stay rejected: only
	// range/let/extra/JS-global names pass.
	const masked = maskStrings(maskValuePlaceholders(fragment))
	const stripped = masked.replace(/\0\d+\0/g, '  ')
	for (const name of collectIdents(stripped)) {
		if (rangeVars.has(name) || letVars.has(name) || extra.has(name) || JS_GLOBALS.has(name))
			continue
		if (name in Math) continue
		fail(
			clauseIndex,
			kind,
			fragment,
			`unknown range variable '${name}' (visible: ${[...rangeVars].join(', ') || '(none)'}) — check the spelling (join/group/let/second-from/into introduce new range variables)`
		)
	}
	try {
		parse(`(function(){ return (${maskValuePlaceholders(fragment)}); })`, { ecmaVersion: 2020 })
	} catch (e) {
		fail(clauseIndex, kind, fragment, `expression does not parse (${(e as Error).message})`)
	}
}

function applyLets(fragment: string, lets: ReadonlyMap<string, string>): string {
	if (lets.size === 0) return fragment
	// AST-safe: skip non-computed Property keys (`{ k: ... }` with `let k`)
	// and non-computed member properties (`u.age` with `let age`), mirroring
	// collectIdents. Falls back to the fragment unchanged when unparseable
	// (the expression check reports it later).
	try {
		const ast = parse(`(${fragment})`, { ecmaVersion: 2020 })
		type Edit = { start: number; end: number; text: string }
		const edits: Edit[] = []
		const walk = (node: unknown, parent: unknown): void => {
			if (node === null || typeof node !== 'object') return
			const n = node as Record<string, unknown>
			if (n.type === 'Identifier' && typeof n.name === 'string' && lets.has(n.name as string)) {
				const p = parent as Record<string, unknown> | null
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
				if (!isMemberProp && !isObjKey) {
					const id = n as unknown as { start: number; end: number }
					edits.push({ start: id.start, end: id.end, text: `(${lets.get(n.name as string)})` })
				}
			}
			for (const v of Object.values(n)) {
				if (Array.isArray(v)) {
					for (const x of v) walk(x, node)
				} else if (v !== null && typeof v === 'object') walk(v, node)
			}
		}
		walk(ast, null)
		if (edits.length === 0) return fragment
		edits.sort((a, b) => b.start - a.start)
		let out = fragment
		for (const e of edits) {
			out = out.slice(0, e.start - 1) + e.text + out.slice(e.end - 1)
		}
		return out
	} catch {
		return fragment
	}
}

function makeLambda(paramNames: string[], bodyText: string): (...args: never[]) => unknown {
	const src = `(${paramNames.join(', ')}) => (${bodyText})`
	// eslint-disable-next-line @typescript-eslint/no-implied-eval
	return new Function(`return (${src});`)() as (...args: never[]) => unknown
}

function noMarkers(fragment: string, clauseIndex: number, kind: string): void {
	if (/\0\d+\0/.test(fragment)) {
		fail(
			clauseIndex,
			kind,
			fragment,
			'unexpected placeholder here — placeholders in this position must be the whole `in ${src}` source'
		)
	}
}

/**
 * Length-preserving mask of NUL value-placeholder sentinels (`\0N\0`): each
 * marker becomes `0`…`0` (same length) so acorn offsets stay identical and
 * AST-safe rewrites (`applyLets`, `checkIdents`, receiver expansion) keep
 * working. Use for parse probes only — emission still splices the verbatim
 * `${...}` expressions.
 */
function maskValuePlaceholders(fragment: string): string {
	return fragment.replace(/\0\d+\0/g, (m) => '0'.repeat(m.length))
}

function isSelectManyTarget(srcText: string): boolean {
	return /\.[A-Za-z_][A-Za-z0-9_]*$/.test(srcText.trim())
}

/**
 * Range variables visible to a select projection: the live range vars plus,
 * for a pending `join … into g`, the stashed outer alias and group alias
 * (C# keeps BOTH live until `select`; the `groupJoin` path fuses them at the
 * terminal select).
 */
function visibleSelectVars(
	rangeVars: ReadonlySet<string>,
	pendingJoins: ReadonlyArray<{ outerVar: string; intoVar: string | null }>
): Set<string> {
	const out = new Set(rangeVars)
	const last = pendingJoins[pendingJoins.length - 1]
	if (last?.intoVar) {
		out.add(last.outerVar)
		out.add(last.intoVar)
	}
	return out
}

export interface DesugarPlan<Output> {
	run(): Queryable<Output>
	clauseCount: number
}

export interface LqOrderKey {
	key: string
	descending: boolean
}

export type LqWriteKind = 'update' | 'delete' | 'insert'

export interface LqWriteHead {
	op: LqWriteKind
	/** Range variable (`update u in ...` / insert-source `from s in ...`); null for target-only insert. */
	rangeVar: string | null
	/** Index of the `${target}` placeholder at construction; expression text at compile. */
	target: number | string
	/** Insert-only: placeholder index of the readable insertion source (`-1` when constant). */
	sourceIndex: number
}

export type LqEmitOp =
	| { type: 'where'; text?: string }
	| { type: 'orderby'; keys: LqOrderKey[]; text?: string }
	| { type: 'select'; selectFrag: string }
	| { type: 'pass' }
	| { type: 'let'; name: string }
	| { type: 'selectMany'; rangeVar: string; outerVar: string; member: string }
	| {
			type: 'join'
			rangeVar: string
			srcIndex: number
			outerKey: string
			innerKey: string
			intoVar: string | null
			outerVar: string
	  }
	| {
			type: 'leftJoin'
			rangeVar: string
			defaultText: string | null
			outerVar: string
			innerVar: string
			innerKeyVar: string
			innerSrc: number
			outerKey: string
			innerKey: string
	  }
	| { type: 'group'; element: string; key: string; intoVar: string | null; scopeVar: string }
	| { type: 'selectInto'; expr: string; intoVar: string }
/** Structural analysis of a read template: provider-free, values-free. */
export interface LqAnalysis {
	rangeVar: string
	sourceIndex: number
	ops: LqEmitOp[]
	lets: Record<string, string>
	/**
	 * Memory features required when emitting with `flavor: 'sync'`.
	 * Derived from lowered operations (not keyword scans): one entry per
	 * emitted optional method, in first-use order. Write analyses report
	 * their kinds separately (see `LqWriteAnalysis.features`).
	 */
	features: MemFeatureId[]
}

/** Structural analysis of a write template for compile emission. */
export interface LqWriteAnalysis {
	op: LqWriteKind
	/** Range variable (`update`/`delete` head) or null (target-only insert). */
	rangeVar: string | null
	/** Source variable (source-driven insert/update/delete) or null (single-target). */
	sourceVar: string | null
	/** Join keys (`on`/`equals` fragments, NUL markers intact); null for single-target. */
	targetKey: string | null
	sourceKey: string | null
	/** Expression index of the write-target placeholder. */
	targetIndex: number
	/** Expression index of the insertion-source placeholder (-1 when constant). */
	sourceIndex: number
	/** `where` fragment texts in source order (NUL markers intact). */
	wheres: string[]
	/** Normalized terminal object selection (receiver-expanded); null for delete. */
	selectFrag: string | null
	/**
	 * Memory features required when emitting with `flavor: 'sync'`: the
	 * write kind's feature first, then features of any source-query
	 * operations required to build the command (currently base-only, but
	 * recorded structurally for forward compatibility).
	 * Single-target insert: `['mem-insert']`; source-driven update/delete:
	 * `['mem-merge']`; every emitted command dispatches to exactly one
	 * write feature whose handlers execute it.
	 */
	features: MemFeatureId[]
}

export type { LqEmitOpKind } from '@linq.ts/core'
export {
	collectEmitFeatures,
	featureForEmitOpKind,
	featureForWriteKind,
	featuresForEmitOpKind,
} from '@linq.ts/core'

/**
 * Union of required features across read ops, deduplicated in first-use
 * order. Base-only templates yield `[]` (no import needed).
 *
 * Delegates to the shared kind-based manifest in `mem-features.ts` — one
 * source of truth with the runtime dispatch (no generated string
 * heuristics, no keyword scans).
 */
function collectOpFeatures(ops: LqEmitOp[]): MemFeatureId[] {
	return collectEmitFeatures(ops.map((op) => op.type as LqEmitOpKind))
}

/** Terminal select shared checks: parseability + duplicate keys (shape-agnostic).
 * The object-literal requirement itself lives in `validateWriteClauses` /
 * `validateWriteTemplate` so its clause index is exact (scalar-select error
 * on clause 4, missing-select error on the tail). Kept separate so both
 * call sites share parse + duplicate-key checks without duplicating them. */
function checkWriteSelectObject(
	frag: string,
	clauseIndex: number,
	kind: string,
	originalText: string
): void {
	// Value placeholders are legal inside write object selects (constant and
	// sourced inserts, computed patches bind primitives inline) — the
	// `noMarkers` read rule applies to expression positions elsewhere. Static
	// validation parses the fragment with markers masked to spaces; runtime
	// builders inline the actual values (see `inlinePlaceholders`).
	const masked = frag.replace(/\0\d+\0/g, '0')
	try {
		parse(`(function(){ return (${masked}); })`, { ecmaVersion: 2020 })
	} catch (e) {
		fail(clauseIndex, kind, originalText, `selection does not parse (${(e as Error).message})`)
	}
	assertNoDuplicateOutputKeys(masked, clauseIndex, kind, originalText)
}

/** Eager head error when the target is a write-only queryable. */
function failWriteTargetIsCommand(op: string, targetIdx: number): never {
	throw new Error(
		`lq ${op}: write target \${${targetIdx}} is a write-only queryable — ` +
			`pass a writable engine root (directCrud(provider).from(...)/table(...)/store(...)) instead.`
	)
}

/** Eager head error for non-binding targets (raw roots, arrays, read sources). */
function failWriteTargetNoBinding(op: string, targetIdx: number, targetValue: unknown): never {
	const got =
		targetValue === null
			? 'null'
			: Array.isArray(targetValue)
				? 'Array'
				: typeof targetValue === 'object'
					? 'object'
					: typeof targetValue
	throw new Error(
		`lq ${op}: write target \${${targetIdx}} must be a writable engine root with a write-target binding (got ${got}); ` +
			`compose it via directCrud(provider).from(...)/table(...)/store(...).`
	)
}

/** Coerce an `lq` write target: raw Array/Set auto-wrap into the async Mem table, tables pass through. */
function coerceWriteTarget(targetValue: unknown): unknown {
	return autoWrapTarget(targetValue, MemStore.instance.from.bind(MemStore.instance))
}

/** Write template plan captured once at construction (no evaluation). */
interface WritePlanSpec {
	op: LqWriteKind
	rangeVar: string | null
	sourceVar: string | null
	targetKey: string | null
	sourceKey: string | null
	targetIdx: number
	sourceIdx: number
	wheres: string[]
	selectFrag: string | null
}

/** Shared structural parse of a write template (no identifier/expression binding). */
function parseWriteTemplate(
	body: string,
	valuesLength: number
): {
	spec: {
		op: LqWriteKind
		rangeVar: string | null
		targetRef: number
		sourceVar: string | null
		sourceRef: number
		targetKey: string | null
		sourceKey: string | null
	}
	shape: { wheres: string[]; selectFrag: string | null }
	scopeVars: Set<string>
} {
	const parsed = parseLqBody(body, valuesLength)
	const clauses = parsed.clauses
	if (parsed.maxPlaceholder >= valuesLength) {
		throw new LqSyntaxError(
			clauses.length,
			'select',
			'',
			`lq: template references \${${parsed.maxPlaceholder}} but only ${valuesLength} value(s) were supplied`
		)
	}
	const mergedHead = mergeWriteSourceFrom(clauses[0].text.trim(), clauses.slice(1))
	const headForValidation = { ...clauses[0], text: mergedHead.headText }
	const spec = validateWriteHead(headForValidation, valuesLength)
	const scopeVars = new Set<string>()
	if (spec.rangeVar) scopeVars.add(spec.rangeVar)
	if (spec.sourceVar) {
		if (scopeVars.has(spec.sourceVar))
			fail(
				clauses[0].index,
				clauses[0].kind,
				clauses[0].text,
				`source variable '${spec.sourceVar}' shadows the target variable`
			)
		scopeVars.add(spec.sourceVar)
	}
	const shape = validateWriteClauses(
		spec.op,
		clauses[0].index,
		clauses[0].kind,
		clauses[0].text,
		clauses.slice(1 + mergedHead.consumed),
		scopeVars
	)
	return { spec, shape, scopeVars }
}

/**
 * Provider-free structural analysis of a write template for compile emission.
 * Mirrors `desugarWrite`'s structural pass (head validation, clause sequence,
 * receiver normalization) but binds no identifier/expression values: fragment
 * parseability is checked with markers masked, and dynamic source-kind checks
 * stay runtime-authoritative. Returns null for unsupported emission shapes so
 * compile mode can fall back to the runtime tag.
 */
export function analyzeWriteStructure(body: string, valuesLength: number): LqWriteAnalysis | null {
	try {
		const { spec, shape } = parseWriteTemplate(body, valuesLength)
		// Source-driven update/delete lower to mergeFrom/deleteFrom commands
		// (single dispatch kind), not update/delete — record the emitted kind.
		const singleTarget = spec.sourceVar === null && spec.targetKey === null
		const emittedKind =
			spec.op === 'update' || spec.op === 'delete'
				? singleTarget
					? spec.op
					: spec.op === 'update'
						? 'mergeFrom'
						: 'deleteFrom'
				: 'insert'
		return {
			op: spec.op,
			rangeVar: spec.rangeVar,
			sourceVar: spec.sourceVar,
			targetIndex: spec.targetRef,
			sourceIndex: spec.sourceRef,
			targetKey: spec.targetKey,
			sourceKey: spec.sourceKey,
			wheres: [...shape.wheres],
			selectFrag: shape.selectFrag,
			features: [featureForWriteKind(emittedKind)],
		}
	} catch {
		return null
	}
}

/** Validate a write template without executing: same structural + expression checks as runtime. */
export function validateWriteTemplate(body: string, values: unknown[]): void {
	const { spec, shape, scopeVars } = parseWriteTemplate(body, values.length)
	if (spec.targetKey !== null && spec.sourceKey !== null) {
		for (const [frag, label] of [
			[spec.targetKey, 'on'],
			[spec.sourceKey, 'equals'],
		] as const) {
			const inlinedKey = inlinePlaceholders(frag, values, 1, label)
			checkIdents(inlinedKey, scopeVars, new Map(), new Set(), 1, label)
			try {
				parse(`(function(){ return (${inlinedKey}); })`, { ecmaVersion: 2020 })
			} catch (e) {
				fail(1, label, frag, `expression does not parse (${(e as Error).message})`)
			}
		}
	}
	const lets = new Map<string, string>()
	for (const frag of shape.wheres) {
		const inlined = inlinePlaceholders(frag, values, 1, 'where')
		checkIdents(inlined, scopeVars, lets, new Set(), 1, 'where')
		try {
			parse(`(function(){ return (${applyLets(inlined, lets)}); })`, { ecmaVersion: 2020 })
		} catch (e) {
			fail(1, 'where', frag, `expression does not parse (${(e as Error).message})`)
		}
	}
	if (shape.selectFrag) {
		const inlinedSelect = inlinePlaceholders(shape.selectFrag, values, 1, 'select')
		checkIdents(inlinedSelect, scopeVars, lets, new Set(), 1, 'select')
		// Object-literal requirement lives on the runtime path itself (not
		// only in `analyzeWriteStructure`): validates emission inputs and
		// keeps the runtime diagnostic identical to the build diagnostic.
		// Exemptions: bare `select <rangeVar>` (clone-row insert) and scalar
		// projections (`select e` / `select e.n`) for scalar targets
		// (`Set<number>` et al — kind checked at execution, not here: the
		// plugin is provider-blind and stubs are untyped).
		const rawFrag = shape.selectFrag.trim()
		const isScalarSelect =
			!rawFrag.startsWith('{') &&
			(spec.op === 'insert'
				? isScalarSelectable(rawFrag, scopeVars)
				: isBareRangeRef(rawFrag, scopeVars))
		if (!rawFrag.startsWith('{') && !isScalarSelect) {
			fail(
				1,
				'select',
				rawFrag,
				'the terminal `select` must be an object literal (`select { … }`) describing the record — scalar projections are not supported for writes'
			)
		}
	}
	void spec
}

/** Scalar-select admissibility for insert: bare range ref (`select e`, the
 * clone-row shape) or a member path off a visible range var (`select e.n`).
 * Whether the target is actually scalar is execution-checked
 * (`assertScalarInsertable`); the gate only admits the shape. */
function isScalarSelectable(fragment: string, scopeVars: ReadonlySet<string>): boolean {
	const t = fragment.trim()
	if (isBareRangeRef(t, scopeVars)) return true
	return /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/.test(t)
}

/** Single-placeholder check shared by all write-head target/source positions. */
function writePlaceholder(
	head: { index: number; kind: string; text: string },
	valuesLength: number,
	text: string
): number {
	const idx = sourcePlaceholderIndex(text)
	if (idx === null)
		fail(
			head.index,
			head.kind,
			head.text,
			'the write target or source must be exactly one ${...} placeholder'
		)
	if (idx >= valuesLength)
		fail(
			head.index,
			head.kind,
			head.text,
			`placeholder \${${idx}} is out of range (${valuesLength} value(s) supplied)`
		)
	return idx
}

/** Validate an operation-first write head; returns target/source refs plus join keys. */
function validateWriteHead(
	head: { index: number; kind: string; text: string },
	valuesLength: number
): {
	op: LqWriteKind
	rangeVar: string | null
	targetRef: number
	sourceVar: string | null
	sourceRef: number
	targetKey: string | null
	sourceKey: string | null
} {
	const headFrag = head.text.trim()
	const op = head.kind as LqWriteKind
	if (op === 'update' || op === 'delete') {
		const driven = splitUpdateDeleteHeadFragment(headFrag)
		if (!driven)
			fail(
				head.index,
				head.kind,
				head.text,
				op === 'update'
					? 'expected `update <var> in ${target} [from <var> in ${source} on <key> equals <key> …] [select { … }]`'
					: 'expected `delete <var> in ${target} [from <var> in ${source} on <key> equals <key> …]`'
			)
		const targetIdx = writePlaceholder(head, valuesLength, driven.target)
		if (driven.sourceVar === null || driven.source === null) {
			return {
				op,
				rangeVar: driven.rangeVar,
				targetRef: targetIdx,
				sourceVar: null,
				sourceRef: -1,
				targetKey: null,
				sourceKey: null,
			}
		}
		if (driven.targetKey === null || driven.sourceKey === null)
			fail(
				head.index,
				head.kind,
				head.text,
				'source-driven update/delete needs `on <target-key> equals <source-key>` on the head'
			)
		const srcIdx = writePlaceholder(head, valuesLength, driven.source)
		if (srcIdx === targetIdx)
			fail(head.index, head.kind, head.text, 'the source must differ from the target')
		return {
			op,
			rangeVar: driven.rangeVar,
			targetRef: targetIdx,
			sourceVar: driven.sourceVar,
			sourceRef: srcIdx,
			targetKey: driven.targetKey,
			sourceKey: driven.sourceKey,
		}
	}
	const parts = splitInsertHeadFragment(headFrag)
	if (!parts)
		fail(
			head.index,
			head.kind,
			head.text,
			'expected `insert in ${target} [from <var> in ${source} …] select { … }`'
		)
	const idx = sourcePlaceholderIndex(parts.target)
	if (idx === null)
		fail(
			head.index,
			head.kind,
			head.text,
			'the write target must be exactly one ${...} placeholder'
		)
	if (idx >= valuesLength)
		fail(
			head.index,
			head.kind,
			head.text,
			`placeholder \${${idx}} is out of range (${valuesLength} value(s) supplied)`
		)
	let sourceVar: string | null = null
	let sourceRef = -1
	const targetKey: string | null = null
	const sourceKey: string | null = null
	if (parts.source !== null) {
		const sIdx = sourcePlaceholderIndex(parts.source)
		if (sIdx === null)
			fail(
				head.index,
				head.kind,
				head.text,
				'the insertion source must be exactly one ${...} placeholder (`from <var> in ${src}`)'
			)
		if (sIdx >= valuesLength)
			fail(
				head.index,
				head.kind,
				head.text,
				`placeholder \${${sIdx}} is out of range (${valuesLength} value(s) supplied)`
			)
		if (sIdx === idx)
			fail(head.index, head.kind, head.text, 'the insertion source must differ from the target')
		sourceVar = parts.sourceVar
		sourceRef = sIdx
	}
	return { op, rangeVar: null, targetRef: idx, sourceVar, sourceRef, targetKey, sourceKey }
}

/** Validate write middle clauses; returns filters + terminal shape. */
function validateWriteClauses(
	op: LqWriteKind,
	headIndex: number,
	headKind: string,
	headText: string,
	tail: { index: number; kind: string; text: string }[],
	scopeVars: Set<string>
): { wheres: string[]; selectFrag: string | null; consumed: number } {
	const rest = tail
	const consumed = 0
	const wheres: string[] = []
	let selectFrag: string | null = null
	let selectIndex = 0
	let selectKind = 'select'
	let selectText = ''
	let selectSeen = false
	for (const clause of rest) {
		const { index, kind, text } = clause
		const frag = text.trim()
		if (kind === 'where') {
			if (selectSeen) fail(index, kind, text, 'no clause may follow the terminal `select`')
			if (/\bfrom\b/.test(maskStrings(frag)))
				fail(
					index,
					kind,
					text,
					'subqueries (`from … select` inside an expression) are not supported — materialize with toArray() first'
				)
			wheres.push(frag)
			continue
		}
		if (kind === 'select') {
			if (selectSeen) fail(index, kind, text, 'only one terminal `select` is allowed')
			if (op === 'delete')
				fail(
					index,
					kind,
					text,
					'`delete` takes no terminal `select` — the command deletes matched rows'
				)
			const normalized = normalizeSelectFragment(frag, scopeVars, index, kind, text)
			checkWriteSelectObject(normalized, index, kind, text)
			selectFrag = normalized
			selectIndex = index
			selectKind = kind
			selectText = text
			selectSeen = true
			continue
		}
		if (kind === 'join' || kind === 'group' || kind === 'orderby')
			fail(
				index,
				kind,
				text,
				`\`${kind}\` is not supported in a write template — use read composition or direct CUD`
			)
		if (['from', 'let', 'update', 'delete', 'insert'].includes(kind))
			fail(index, kind, text, `\`${kind}\` is not supported in a write template`)
		fail(index, kind, text, 'unsupported clause')
	}
	// Scalar `select e` diagnoses as the object-literal requirement on its own
	// clause — never as the generic "query must start with …" head error that
	// `parseWriteTemplate`'s fallback probe would otherwise surface.
	// Insert-only: scalar selects (`select e` / `select e.n`) pass through
	// for scalar targets — kind-mismatch (scalar rows into an object table)
	// is execution-checked (`assertScalarInsertable`), not a build error.
	if (op === 'update' || op === 'insert') {
		const isScalar =
			op === 'insert' && selectFrag !== null && isScalarSelectable(selectFrag, scopeVars)
		const needsObjectSelect =
			selectFrag === null || (!selectFrag.trim().startsWith('{') && !isScalar)
		if (needsObjectSelect) {
			if (selectFrag === null)
				fail(
					tail.length > 0 ? tail[tail.length - 1].index : headIndex,
					tail.length > 0 ? tail[tail.length - 1].kind : headKind,
					tail.length > 0 ? tail[tail.length - 1].text : headText,
					op === 'update'
						? 'an `update` requires a terminal object `select` (`select { … }`) describing the patch'
						: 'an `insert` requires a terminal object `select` (`select { … }`) describing the record'
				)
			fail(
				selectIndex,
				selectKind,
				selectText,
				'the terminal `select` must be an object literal (`select { … }`) describing the record — scalar projections are not supported for writes'
			)
		}
	}
	return { wheres, selectFrag, consumed }
}

/**
 * Lower a validated write template to a deferred `WriteOnlyQueryable`.
 * Construction captures placeholder values once and performs no reads or
 * writes; result modes bind at consumption. The binding re-resolves at
 * execution so transaction ownership is always authoritative.
 */
function desugarWrite<Output>(body: string, values: unknown[]): DesugarPlan<Output> {
	const { spec, shape } = parseWriteTemplate(body, values.length)
	const lets = new Map<string, string>()
	for (const frag of shape.wheres) {
		const inlined = inlinePlaceholders(frag, values, 1, 'where')
		checkIdents(inlined, scopeVarsOf(spec), lets, new Set(), 1, 'where')
		try {
			parse(`(function(){ return (${applyLets(inlined, lets)}); })`, { ecmaVersion: 2020 })
		} catch (e) {
			fail(1, 'where', frag, `expression does not parse (${(e as Error).message})`)
		}
	}
	if (spec.targetKey !== null && spec.sourceKey !== null) {
		for (const [frag, label] of [
			[spec.targetKey, 'on'],
			[spec.sourceKey, 'equals'],
		] as const) {
			const inlinedKey = inlinePlaceholders(frag, values, 1, label)
			checkIdents(inlinedKey, scopeVarsOf(spec), lets, new Set(), 1, label)
			try {
				parse(`(function(){ return (${inlinedKey}); })`, { ecmaVersion: 2020 })
			} catch (e) {
				fail(1, label, frag, `expression does not parse (${(e as Error).message})`)
			}
		}
	}
	if (shape.selectFrag) {
		const inlinedSelect = inlinePlaceholders(shape.selectFrag, values, 1, 'select')
		checkIdents(inlinedSelect, scopeVarsOf(spec), lets, new Set(), 1, 'select')
	}
	const planSpec: WritePlanSpec = {
		op: spec.op,
		rangeVar: spec.rangeVar,
		sourceVar: spec.sourceVar,
		targetKey: spec.targetKey,
		sourceKey: spec.sourceKey,
		targetIdx: spec.targetRef,
		sourceIdx: spec.sourceRef,
		wheres: [...shape.wheres],
		selectFrag: shape.selectFrag,
	}
	return {
		clauseCount: shape.wheres.length + 2,
		run() {
			const rawTarget = values[planSpec.targetIdx]
			const targetValue = coerceWriteTarget(rawTarget)
			const sourceValue = planSpec.sourceIdx >= 0 ? values[planSpec.sourceIdx] : undefined
			if (isWriteOnlyQueryable(targetValue))
				failWriteTargetIsCommand(planSpec.op, planSpec.targetIdx)
			if (!isTable(targetValue))
				failWriteTargetNoBinding(planSpec.op, planSpec.targetIdx, rawTarget)
			const pending: PendingWriteOptions = { options: null }
			return buildWriteSource<Output>(planSpec, targetValue, sourceValue, pending, values)
		},
	}
}

function scopeVarsOf(spec: { rangeVar: string | null; sourceVar: string | null }): Set<string> {
	const scopeVars = new Set<string>()
	if (spec.rangeVar) scopeVars.add(spec.rangeVar)
	if (spec.sourceVar) scopeVars.add(spec.sourceVar)
	return scopeVars
}

/**
 * Shared deferred write constructor for runtime + compiled templates.
 *
 * Takes NUL-marked fragments (`wheres`, `selectFrag`) plus the placeholder
 * `values` array, validates target/source kinds identically to the runtime
 * tag (write-only rejection, binding requirement, readable-source checks at
 * execution), and returns a lazy single-execution `WriteOnlyQueryable`.
 * Target/source expressions are evaluated once by the caller before invoking
 * this helper; fragment lambdas are built at execution from the marked texts.
 */
export function constructLqWrite<Output>(args: {
	op: LqWriteKind
	rangeVar: string | null
	sourceVar: string | null
	targetKey: string | null
	sourceKey: string | null
	targetValue: unknown
	sourceValue: unknown
	targetIndex: number
	sourceIndex: number
	wheres: string[]
	selectFrag: string | null
	values: unknown[]
}): WriteOnlyQueryable<Output> {
	const rawTarget = args.targetValue
	const targetValue = coerceWriteTarget(rawTarget)
	if (isWriteOnlyQueryable(targetValue)) failWriteTargetIsCommand(args.op, args.targetIndex)
	if (!isTable(targetValue)) failWriteTargetNoBinding(args.op, args.targetIndex, rawTarget)
	const planSpec: WritePlanSpec = {
		op: args.op,
		rangeVar: args.rangeVar,
		sourceVar: args.sourceVar,
		targetKey: args.targetKey,
		sourceKey: args.sourceKey,
		targetIdx: args.targetIndex,
		sourceIdx: args.sourceIndex,
		wheres: [...args.wheres],
		selectFrag: args.selectFrag,
	}
	const pending: PendingWriteOptions = { options: null }
	return buildWriteSource<Output>(planSpec, targetValue, args.sourceValue, pending, args.values)
}

/**
 * Emit a parser-free direct-verb write call for a write analysis.
 * `exprs` are verbatim placeholder expressions in index order; each
 * referenced one evaluates once into a `__vN` binding (matching runtime
 * construction-time capture). Guards + dispatch run lazily inside
 * `constructLqEmitWrite` from `@linq.ts/lq/emit`, so compiled output
 * imports no `@linq.ts/lq` runtime and bundles no parser/desugar.
 */
export function emitWriteCall(
	analysis: LqWriteAnalysis,
	exprs: string[],
	options: AnalyzeOptions = {}
): string {
	const sync = options.flavor === 'sync'
	const helper = sync ? 'constructLqEmitWriteSync' : 'constructLqEmitWrite'
	const fn = sync ? '' : 'async'
	const NUL = String.fromCharCode(0)
	const referenced = new Set<number>([analysis.targetIndex])
	if (analysis.sourceIndex >= 0) referenced.add(analysis.sourceIndex)
	const collect = (s: string): void => {
		let i = s.indexOf(NUL)
		while (i !== -1) {
			const end = s.indexOf(NUL, i + 1)
			if (end !== -1) {
				const n = Number(s.slice(i + 1, end))
				if (Number.isInteger(n) && n >= 0) referenced.add(n)
			}
			i = s.indexOf(NUL, i + 1)
		}
	}
	for (const w of analysis.wheres) collect(w)
	if (analysis.selectFrag !== null) collect(analysis.selectFrag)
	if (analysis.targetKey !== null) collect(analysis.targetKey)
	if (analysis.sourceKey !== null) collect(analysis.sourceKey)
	const decls = [...referenced]
		.sort((a, b) => a - b)
		.map((i) => `__v${i}: (${exprs[i] ?? 'undefined'})`)
	const at = (i: number): string => `__v[${i}]`
	const inlineFrag = (frag: string): string =>
		frag.replace(/\0(\d+)\0/g, (_m, n) => `${at(Number(n))}`)
	const t = at(analysis.targetIndex)
	const sVal = analysis.sourceIndex >= 0 ? at(analysis.sourceIndex) : 'undefined'
	const oplit = JSON.stringify(analysis.op)
	const rv = analysis.rangeVar
	const sv = analysis.sourceVar
	const scopeParams = rv === null ? (sv as string) : sv !== null ? `${rv}, ${sv}` : rv
	const mkPred = (frag: string): string => `(${scopeParams}) => (${inlineFrag(frag)})`
	let build: string
	// Guard-then-wrap: raw Array/Set targets auto-wrap through the
	// idempotent flavor `__emit.from` before the binding check (runtime
	// `coerceWriteTarget` parity); write-only commands still reject.
	// (`__emit` here is the write namespace `emit`/`emit-sync`, which also
	// re-exports flavor `from`; reads use the CUD-free `emit-read` modules.)
	const wrapHead = `const __tgt = __emit.wrapLqWriteTarget(${t}, ${oplit}, ${analysis.targetIndex}, __emit.from);`
	if (analysis.op === 'insert' && analysis.sourceIndex < 0) {
		const sel = inlineFrag(analysis.selectFrag as string)
		build =
			`(${fn}(__o) => { ${wrapHead}` +
			` const __record = (() => (${sel}))();` +
			` return { ...__o, kind: 'insert', rows: [__record] }; })`
	} else if (analysis.op === 'insert') {
		const sel = inlineFrag(analysis.selectFrag as string)
		const preds = analysis.wheres.map(mkPred).join(', ')
		build =
			`(${fn}(__o) => { ${wrapHead}` +
			` const __src = ${sVal};` +
			` const __rows = (typeof __src.toArray === 'function' ? __src.toArray() : [...__src]);` +
			` const __preds = [${preds}];` +
			` const __recs = [];` +
			` for (const __r of __rows) {` +
			` if (__preds.every((__p) => __p(__r))) { const ${sv} = __r; __recs.push((() => (${sel}))()); } }` +
			` return { ...__o, kind: 'insert', rows: __recs }; })`
	} else if (sv === null) {
		const preds = analysis.wheres.map(mkPred)
		const match =
			preds.length === 0
				? '{}'
				: preds.length === 1
					? `(${preds[0]})`
					: `((__row) => (${preds.map((p) => `(${p})(__row)`).join(' && ')}))`
		const patch =
			analysis.op === 'update'
				? `, patch: (${rv}) => (${inlineFrag(analysis.selectFrag as string)})`
				: ''
		const scopeLit = analysis.wheres.length > 0 ? 'true' : 'false'
		build =
			`(${fn}(__o) => { ${wrapHead}` +
			` __emit.assertLqWriteScope(${oplit}, ${scopeLit}, __o);` +
			` return { ...__o, kind: ${oplit}, match: ${match}${patch} }; })`
	} else {
		const tk = inlineFrag(analysis.targetKey as string)
		const sk = inlineFrag(analysis.sourceKey as string)
		const preds = analysis.wheres.map(mkPred)
		const keyMatch = `((${scopeParams}) => (((${tk}) === (${sk}))))`
		const full =
			preds.length === 0
				? keyMatch
				: `((${scopeParams}) => ((${keyMatch})(${scopeParams}) && (${preds.map((p) => `(${p})(${scopeParams})`).join(' && ')})))`
		const wrapSrc = `(r) => __emit.from(r)`
		if (analysis.op === 'delete') {
			build =
				`(${fn}(__o) => { ${wrapHead}` +
				` const __m = __emit.readLqEmitMergeSource(${sVal}, ${oplit}, ${analysis.sourceIndex}, ${wrapSrc});` +
				` return { ...__o, kind: 'deleteFrom', source: __m.passthrough, match: ${full} }; })`
		} else {
			const sel = inlineFrag(analysis.selectFrag as string)
			build =
				`(${fn}(__o) => { ${wrapHead}` +
				` const __m = __emit.readLqEmitMergeSource(${sVal}, ${oplit}, ${analysis.sourceIndex}, ${wrapSrc});` +
				` return { ...__o, kind: 'mergeFrom', source: __m.passthrough, match: ${full}, whenMatched: ((${scopeParams}) => (${sel})) }; })`
		}
	}
	const vals = exprs.map((_, i) => (referenced.has(i) ? `__s.__v${i}` : 'undefined')).join(', ')
	// Write emission references the `__emit` write namespace only (`from`
	// re-exported per flavor there too + write helpers). The plugin splices
	// one namespace import; reads reference the same spelling via the
	// CUD-free `emit-read` modules, so read-only bundles stay CUD-free
	// while the emitted code shape is uniform.
	if (sync) {
		// Sync write-only: `constructLqEmitWriteSync` closes over
		// `SyncWriteOnlyQueryable` directly — no ctor param, no plugin splice.
		const inner = `((__v) => __emit.${helper}({ target: __v[${analysis.targetIndex}], command: ${build} }))([${vals}])`
		return `((__s) => ${inner})({ ${decls.join(', ')} })`
	}
	const call = `((__s) => ((__v) => __emit.${helper}({ target: __v[${analysis.targetIndex}], command: ${build} }))([${vals}]))({ ${decls.join(', ')} })`
	return call
}
interface LqWriteDispatch {
	supportsReturning(): boolean
	execute(command: never): Promise<number>
	executeReturning(command: never): Promise<readonly never[]>
}
function resolveLqWriteBinding(
	targetValue: unknown,
	op: string,
	targetIdx: number
): LqWriteDispatch {
	const target = coerceWriteTarget(targetValue)
	if (isTable(target)) {
		const table = target as ATable<object, unknown>
		return {
			supportsReturning: () => table.supportsReturning(),
			execute: (command: never) => table.executeCommand(command as never),
			executeReturning: (command: never) =>
				table.executeCommandReturning(command as never) as unknown as Promise<readonly never[]>,
		}
	}
	throw new Error(
		`lq ${op}: write target \${${targetIdx}} must be a writable engine root with a write-target binding; ` +
			`raw read roots and arrays are invalid write targets.`
	)
}

/** Empty-match-safe `Match`: AND of per-where fragments in source order. */
function buildLqWriteMatch(
	rangeVar: string | null,
	wheres: string[],
	clauseIndex: number,
	values: unknown[]
): Record<string, never> | ((row: never) => boolean) {
	if (wheres.length === 0) return {}
	// One combined lambda: the expression compiler parses a single arrow
	// body, so AND the inlined fragments textually instead of closing over
	// per-where lambdas (a closure over lambdas is not parseable SQL).
	const inlined = wheres.map((frag) => inlineLqWriteWhere(frag, values, clauseIndex))
	const combined = inlined.map((f) => `(${f})`).join(' && ')
	const lambda = makeLambda([rangeVar as string], combined)
	try {
		parsePredicate(lambda as (entry: never) => boolean)
	} catch (e) {
		throw wrapParseError(e, clauseIndex, 'where', wheres.join(' / '))
	}
	return lambda as (row: never) => boolean
}

/** Inline value placeholders in a write filter; reject leaked target markers. */
function inlineLqWriteWhere(frag: string, values: unknown[], clauseIndex: number): string {
	return frag.replace(/\0(\d+)\0/g, (_m, n) => {
		const v = values[Number(n)]
		const vt = typeof v
		if (vt !== 'number' && vt !== 'string' && vt !== 'boolean' && v !== null && v !== undefined)
			throw wrapParseError(
				new Error(`placeholder \${${n}} holds a non-primitive value in filter position`),
				clauseIndex,
				'where',
				frag
			)
		if (v === undefined) return 'undefined'
		if (v === null) return 'null'
		return JSON.stringify(v)
	})
}

/** Computed `Patch` from the terminal object select (projected fields only). */
function buildLqWritePatch(
	rangeVar: string,
	selectFrag: string,
	values: unknown[]
): (row: never) => Record<string, unknown> {
	const inlinedFrag = inlinePlaceholders(selectFrag, values, 1, 'select')
	const m = matchReceiverProjection(inlinedFrag)
	const expanded = m ? expandReceiverBody(m.receiver, m.body) : inlinedFrag
	const lambda = makeLambda([rangeVar], `(${expanded})`) as (row: never) => Record<string, unknown>
	try {
		parseObject(lambda as (entry: never) => Record<string, unknown>)
	} catch (e) {
		throw wrapParseError(e, 1, 'select', selectFrag)
	}
	return (row: never): Record<string, unknown> => lambda(row) as Record<string, unknown>
}

/** Computed pair `Patch` for source-driven update (both range vars in scope). */
function buildLqMergePatch(
	targetVar: string,
	sourceVar: string,
	selectFrag: string,
	values: unknown[]
): (target: never, source: never) => Record<string, unknown> {
	const inlinedFrag = inlinePlaceholders(selectFrag, values, 1, 'select')
	const m = matchReceiverProjection(inlinedFrag)
	const expanded = m ? expandReceiverBody(m.receiver, m.body) : inlinedFrag
	const lambda = makeLambda([targetVar, sourceVar], `(${expanded})`) as (
		target: never,
		source: never
	) => Record<string, unknown>
	try {
		parseBinaryObject(lambda as (target: never, source: never) => Record<string, unknown>)
	} catch (e) {
		throw wrapParseError(e, 1, 'select', selectFrag)
	}
	return lambda
}

/** Pair key equality `match` for source-driven update/delete (`on`/`equals`). */
function buildLqMergeMatch(
	targetVar: string,
	sourceVar: string,
	targetKey: string,
	sourceKey: string,
	values: unknown[]
): (target: never, source: never) => boolean {
	const inlinedTarget = inlinePlaceholders(targetKey, values, 1, 'on')
	const inlinedSource = inlinePlaceholders(sourceKey, values, 1, 'equals')
	const body = `((${inlinedTarget}) === (${inlinedSource}))`
	const lambda = makeLambda([targetVar, sourceVar], body) as (
		target: never,
		source: never
	) => boolean
	try {
		parseBinaryPredicate(lambda)
	} catch (e) {
		throw wrapParseError(e, 1, 'on', `${targetKey} equals ${sourceKey}`)
	}
	return lambda
}

/** Pair `where` predicate for source-driven update/delete (AND over the pair). */
function buildLqMergeWhere(
	targetVar: string,
	sourceVar: string,
	wheres: string[],
	values: unknown[]
): ((target: never, source: never) => boolean) | null {
	if (wheres.length === 0) return null
	const combined = wheres
		.map((frag) => `(${inlinePlaceholders(frag, values, 2, 'where')})`)
		.join(' && ')
	const lambda = makeLambda([targetVar, sourceVar], combined) as (
		target: never,
		source: never
	) => boolean
	try {
		parseBinaryPredicate(lambda)
	} catch (e) {
		throw wrapParseError(e, 2, 'where', wheres.join(' / '))
	}
	return lambda
}

/**
 * Adapt a source-driven `update`/`delete` source value to the one-shot
 * `Queryable` the `mergeFrom`/`deleteFrom` commands consume: a single
 * source read per execution. Queryables pass through (their `toArray`
 * is called once at dispatch); plain iterables (arrays/sets) get a
 * one-shot memory `Queryable` so `mergeFrom`/`deleteFrom` treat them
 * like any other source without a second execution.
 */
function toMergeSource<Source>(
	sourceValue: unknown,
	op: string,
	sourceIdx: number,
	sourceVar: string | null
): Queryable<Source> {
	assertReadableQueryable(sourceValue, `${op} source`)
	if (sourceValue != null && typeof (sourceValue as Queryable<Source>).toArray === 'function') {
		return sourceValue as Queryable<Source>
	}
	if (
		sourceValue != null &&
		typeof (sourceValue as Iterable<Source>)[Symbol.iterator] === 'function' &&
		typeof sourceValue !== 'string'
	) {
		return MemStore.instance.from([
			...(sourceValue as Iterable<Source>),
		]) as unknown as Queryable<Source>
	}
	void sourceVar
	throw new Error(
		`lq ${op}: source \${${sourceIdx}} must be Entry[] | SubQueryable | Queryable (got ${describeLqValue(sourceValue)})`
	)
}

/** Single-evaluation source-driven `update` executor: read source once, then one merge. */
async function runSourceDrivenUpdate(
	plan: WritePlanSpec,
	targetValue: unknown,
	sourceValue: unknown,
	options: WriteCommandOptions,
	writeValues: unknown[]
): Promise<{ kind: 'mergeFrom'; source: Queryable<never>; command: Record<string, unknown> }> {
	void targetValue
	void plan
	const targetVar = plan.rangeVar as string
	const sourceVar = plan.sourceVar as string
	// Construction-time validation (keys + patch parseability): fail BEFORE
	// any source read so invalid templates leave the target untouched, with
	// clause-index diagnostics matching single-target writes.
	const match = buildLqMergeMatch(
		targetVar,
		sourceVar,
		plan.targetKey as string,
		plan.sourceKey as string,
		writeValues
	)
	const pairWhere = buildLqMergeWhere(targetVar, sourceVar, plan.wheres, writeValues)
	const patch = buildLqMergePatch(targetVar, sourceVar, plan.selectFrag as string, writeValues)
	// Single source read per execution, then one provider command.
	const source = toMergeSource<never>(sourceValue, plan.op, plan.sourceIdx, plan.sourceVar)
	const fullMatch =
		pairWhere === null
			? match
			: (t: never, s: never) => match(t, s) && (pairWhere as (t: never, s: never) => boolean)(t, s)
	return {
		kind: 'mergeFrom',
		source,
		command: { ...options, kind: 'mergeFrom', source, match: fullMatch, whenMatched: patch },
	}
}

/** Single-evaluation source-driven `delete` executor: read source once, then one delete. */
async function runSourceDrivenDelete(
	plan: WritePlanSpec,
	sourceValue: unknown,
	writeValues: unknown[]
): Promise<{ kind: 'deleteFrom'; source: Queryable<never>; command: Record<string, unknown> }> {
	const targetVar = plan.rangeVar as string
	const sourceVar = plan.sourceVar as string
	const match = buildLqMergeMatch(
		targetVar,
		sourceVar,
		plan.targetKey as string,
		plan.sourceKey as string,
		writeValues
	)
	const pairWhere = buildLqMergeWhere(targetVar, sourceVar, plan.wheres, writeValues)
	const source = toMergeSource<never>(sourceValue, plan.op, plan.sourceIdx, plan.sourceVar)
	const fullMatch =
		pairWhere === null
			? match
			: (t: never, s: never) => match(t, s) && (pairWhere as (t: never, s: never) => boolean)(t, s)
	return {
		kind: 'deleteFrom',
		source,
		command: { kind: 'deleteFrom', source, match: fullMatch },
	}
}
function evalLqInsertRecord(selectFrag: string, values: unknown[]): Record<string, unknown> {
	const inlinedFrag = inlinePlaceholders(selectFrag, values, 1, 'select')
	if (!inlinedFrag.trim().startsWith('{')) {
		// Scalar target (`Set<number>`): no object shape to validate — the
		// runner kind-checks (`assertScalarInsertable`). parseObject would
		// reject the fragment; skip it, mirror the compiled emit path.
		const lambda = makeLambda([], `(${inlinedFrag})`) as () => Record<string, unknown>
		return lambda() as Record<string, unknown>
	}
	const lambda = makeLambda([], `(${inlinedFrag})`) as () => Record<string, unknown>
	try {
		parseObject(lambda as (entry: never) => Record<string, unknown>)
	} catch (e) {
		throw wrapParseError(e, 1, 'select', selectFrag)
	}

	return lambda() as Record<string, unknown>
}

/** Read + project the insertion source once; provider insert runs after. */
async function readLqInsertSource(
	sourceValue: unknown,
	sourceVar: string,
	wheres: string[],
	selectFrag: string,
	op: string,
	sourceIdx: number,
	values: unknown[]
): Promise<Record<string, unknown>[]> {
	assertReadableQueryable(sourceValue, 'insert source')
	// Insertion sources mirror `from()` roots: plain iterables (arrays/sets)
	// plus queryables with `toArray`. Provider `from()` roots are query
	// sources, so they flow through the same path.
	let rows: unknown[]
	if (
		sourceValue != null &&
		typeof (sourceValue as QueryableShape<unknown>).toArray === 'function'
	) {
		rows = (await (sourceValue as QueryableShape<unknown>).toArray()) as unknown[]
	} else if (
		sourceValue != null &&
		typeof (sourceValue as Iterable<unknown>)[Symbol.iterator] === 'function' &&
		typeof sourceValue !== 'string'
	) {
		rows = [...(sourceValue as Iterable<unknown>)]
	} else {
		throw new Error(
			`lq ${op}: insertion source \${${sourceIdx}} must be Entry[] | SubQueryable | Queryable (got ${describeLqValue(sourceValue)})`
		)
	}
	const inlinedSelect = inlinePlaceholders(selectFrag, values, 1, 'select')
	const project = makeLambda([sourceVar], `(${inlinedSelect})`) as (
		row: unknown
	) => Record<string, unknown>
	if (!inlinedSelect.trim().startsWith('{')) {
		// Scalar select into a scalar target: same skip as evalLqInsertRecord.
		const projected: Record<string, unknown>[] = []
		for (const row of rows) {
			let keep = true
			for (const frag of wheres) {
				const inlinedWhere = inlinePlaceholders(frag, values, 2, 'where')
				const pred = makeLambda([sourceVar], inlinedWhere) as (row: unknown) => boolean
				try {
					parsePredicate(pred as (entry: never) => boolean)
				} catch (e) {
					throw wrapParseError(e, 2, 'where', frag)
				}
				if (!pred(row)) {
					keep = false
					break
				}
			}
			if (keep) projected.push(project(row))
		}
		return projected
	}
	try {
		parseObject(project as (entry: never) => Record<string, unknown>)
	} catch (e) {
		throw wrapParseError(e, 1, 'select', selectFrag)
	}
	const projected: Record<string, unknown>[] = []
	for (const row of rows) {
		let keep = true
		for (const frag of wheres) {
			const inlinedWhere = inlinePlaceholders(frag, values, 2, 'where')
			const pred = makeLambda([sourceVar], inlinedWhere) as (row: unknown) => boolean
			if (!pred(row)) {
				keep = false
				break
			}
		}
		if (!keep) continue
		projected.push(project(row))
	}
	return projected.map((record) => ({ ...record }))
}

function describeLqValue(v: unknown): string {
	if (v === null) return 'null'
	if (Array.isArray(v)) return `Array(${v.length})`
	if (typeof v === 'object') return (v as object).constructor?.name ?? 'object'
	return typeof v
}

/** Deferred write command against the captured target value. */
function buildWriteSource<Output>(
	plan: WritePlanSpec,
	targetValue: unknown,
	sourceValue: unknown,
	pending: PendingWriteOptions,
	writeValues: unknown[]
): WriteOnlyQueryable<Output> {
	const isSourceDrivenWrite =
		(plan.sourceVar !== null && plan.sourceIdx >= 0) || plan.targetKey !== null
	const runCount = async (): Promise<number> => {
		const binding = resolveLqWriteBinding(targetValue, plan.op, plan.targetIdx)
		const options = (pending.options ?? {}) as WriteCommandOptions
		if (isSourceDrivenWrite && (plan.op === 'update' || plan.op === 'delete')) {
			// Preflight BEFORE any lambda validation or source read: binding
			// + readability checks and the predicate-free full-table guard
			// reject without mutation, matching single-target semantics.
			assertReadableQueryable(sourceValue, `${plan.op} source`)
			if (plan.wheres.length === 0 && options.allowFullTable !== true)
				throw new Error(
					'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
				)
			if (plan.op === 'update') {
				const built = await runSourceDrivenUpdate(
					plan,
					targetValue,
					sourceValue,
					options,
					writeValues
				)
				return binding.execute(built.command as never)
			}
			const built = await runSourceDrivenDelete(plan, sourceValue, writeValues)
			return binding.execute({ ...options, ...built.command } as never)
		}
		if (plan.op === 'update' || plan.op === 'delete') {
			const match = buildLqWriteMatch(plan.rangeVar, plan.wheres, 2, writeValues)
			const patch =
				plan.op === 'update'
					? buildLqWritePatch(plan.rangeVar as string, plan.selectFrag as string, writeValues)
					: undefined
			const command = {
				...options,
				kind: plan.op,
				match,
				...(plan.op === 'update' ? { patch } : {}),
			} as never
			return binding.execute(command)
		}
		if (plan.sourceIdx < 0) {
			const record = evalLqInsertRecord(plan.selectFrag as string, writeValues)
			return binding.execute({ ...options, kind: 'insert', rows: [record] } as never)
		}
		const records = await readLqInsertSource(
			sourceValue,
			plan.sourceVar as string,
			plan.wheres,
			plan.selectFrag as string,
			plan.op,
			plan.sourceIdx,
			writeValues
		)
		return binding.execute({ ...options, kind: 'insert', rows: records } as never)
	}
	const runRows = async (): Promise<readonly Output[]> => {
		const binding = resolveLqWriteBinding(targetValue, plan.op, plan.targetIdx)
		const options = (pending.options ?? {}) as WriteCommandOptions
		if (!binding.supportsReturning()) {
			throw new Error(
				`lq ${plan.op}: toArray() is not supported on this target — the provider cannot produce returning row snapshots for this command; use count()/await instead.`
			)
		}
		if (isSourceDrivenWrite && (plan.op === 'update' || plan.op === 'delete')) {
			assertReadableQueryable(sourceValue, `${plan.op} source`)
			if (plan.wheres.length === 0 && options.allowFullTable !== true)
				throw new Error(
					'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
				)
			if (plan.op === 'update') {
				const built = await runSourceDrivenUpdate(
					plan,
					targetValue,
					sourceValue,
					options,
					writeValues
				)
				return binding.executeReturning(built.command as never) as unknown as Promise<
					readonly Output[]
				>
			}
			const built = await runSourceDrivenDelete(plan, sourceValue, writeValues)
			return binding.executeReturning({
				...options,
				...built.command,
			} as never) as unknown as Promise<readonly Output[]>
		}
		if (plan.op === 'update' || plan.op === 'delete') {
			const match = buildLqWriteMatch(plan.rangeVar, plan.wheres, 2, writeValues)
			const patch =
				plan.op === 'update'
					? buildLqWritePatch(plan.rangeVar as string, plan.selectFrag as string, writeValues)
					: undefined
			const command = {
				...options,
				kind: plan.op,
				match,
				...(plan.op === 'update' ? { patch } : {}),
			} as never
			return binding.executeReturning(command) as unknown as Promise<readonly Output[]>
		}
		if (plan.sourceIdx < 0) {
			const record = evalLqInsertRecord(plan.selectFrag as string, writeValues)
			return binding.executeReturning({
				...options,
				kind: 'insert',
				rows: [record],
			} as never) as unknown as Promise<readonly Output[]>
		}
		const records = await readLqInsertSource(
			sourceValue,
			plan.sourceVar as string,
			plan.wheres,
			plan.selectFrag as string,
			plan.op,
			plan.sourceIdx,
			writeValues
		)
		return binding.executeReturning({
			...options,
			kind: 'insert',
			rows: records,
		} as never) as unknown as Promise<readonly Output[]>
	}
	return new WriteOnlyQueryable<Output>(
		{ runCount, runRows },
		{ owner: {}, pendingWriteOptions: pending }
	)
}
export function desugar<Output>(body: string, values: unknown[]): DesugarPlan<Output> {
	const parsed = parseLqBody(body, values.length)
	const clauses = parsed.clauses
	if (parsed.maxPlaceholder >= values.length) {
		throw new LqSyntaxError(
			clauses.length,
			'select',
			'',
			`lq: template references \${${parsed.maxPlaceholder}} but only ${values.length} value(s) were supplied`
		)
	}
	// Operation-first write templates (`update/delete/insert` head) follow a
	// separate lowering path -- see `desugarWrite`. Never mix read/write.
	const firstKind: string | undefined = clauses[0]?.kind
	if (firstKind === 'update' || firstKind === 'delete' || firstKind === 'insert') {
		return desugarWrite<Output>(body, values)
	}
	// ---- structural validation pass (no provider needed) ----
	const rangeVars = new Set<string>()
	const lets = new Map<string, string>()
	/** Range-var-colliding `let` names shadowed to their fresh name. */
	const letRenames = new Map<string, string>()
	let fromCount = 0
	let selectSeen = false
	let chainJoinCount = 0
	let lastGroupOp: Op | null = null
	// Non-terminal `join` leaves scope as __join: later join/group clauses would
	// need join-fusion the runtime never implements — fail fast instead.
	let joinPending = false
	/**
	 * `group <elem> by <key> into g`: <elem>/<key> fragments address the
	 * pre-group scope; post-`into` key-only filters push down onto them.
	 */
	let groupIntoKey: { elem: string; key: string; scopeVar: string } | null = null
	interface JoinInfo {
		rangeVar: string
		srcIdx: number | null
		srcText: string
		intoVar: string | null
		outerVar: string
		outerKey: string
		innerKey: string
	}
	const pendingJoins: JoinInfo[] = []
	interface Op {
		type: string
		[k: string]: unknown
	}
	const ops: Op[] = []
	for (const rawClause of clauses) {
		const { index, kind } = rawClause
		// Alpha-renamed lets shadow: later mentions of a colliding name resolve
		// to the fresh name (both execution and compile emission agree). A
		// `let` clause defines its name here — only its rhs is rewritten, so a
		// repeated colliding `let` shadows again (`u$2`) instead of overwriting.
		const letDef = kind === 'let' ? splitLetFragment(rawClause.text.trim()) : null
		const text =
			letDef === null
				? applyLetRenames(rawClause.text, letRenames)
				: `${letDef.name} = ${applyLetRenames(letDef.expr, letRenames)}`
		const frag = text.trim()
		if (kind === 'from') {
			fromCount++
			if (selectSeen) fail(index, kind, text, 'no clause may follow the terminal `select`')
			const dif = matchDefaultIfEmpty(frag)
			if (dif) {
				if (pendingJoins.length === 0)
					fail(
						index,
						kind,
						text,
						'`from ... in <g>.DefaultIfEmpty()` needs a preceding `join ... into <g>` for the same group'
					)
				const j = pendingJoins[pendingJoins.length - 1]
				if (dif.groupVar !== j.intoVar)
					fail(
						index,
						kind,
						text,
						`'${dif.groupVar}.DefaultIfEmpty()' does not match the pending \`join ... into ${j.intoVar}\``
					)
				if (fromCount > 2 || rangeVars.size > 1)
					fail(
						index,
						kind,
						text,
						'left-join `from` after `join...into` supports only a single base range variable'
					)
				noMarkers(dif.defaultText ?? '', index, kind)
				if (dif.defaultText)
					checkIdents(
						applyLets(dif.defaultText, lets),
						rangeVars,
						lets,
						new Set([dif.rangeVar]),
						index,
						kind
					)
				ops.push({
					type: 'leftJoin',
					clauseIndex: index,
					text,
					join: j,
					rangeVar: dif.rangeVar,
					defaultText: dif.defaultText,
				})
				rangeVars.add(dif.rangeVar)
				continue
			}
			const parts = splitFromFragment(frag)
			if (!parts)
				fail(
					index,
					kind,
					text,
					'expected `from <var> in ${src}` (or `from <var> in <group>.DefaultIfEmpty()`)'
				)
			if (fromCount === 1) {
				const srcIdx = sourcePlaceholderIndex(parts.source)
				if (srcIdx === null)
					fail(index, kind, text, 'the first `from` source must be exactly one ${...} placeholder')
				if (srcIdx >= values.length)
					fail(
						index,
						kind,
						text,
						`placeholder \${${srcIdx}} is out of range (${values.length} value(s) supplied)`
					)
				ops.push({ type: 'base', clauseIndex: index, text, rangeVar: parts.rangeVar, srcIdx })
				rangeVars.add(parts.rangeVar)
			} else {
				// A `from` following where/orderby/select/group/join is a
				// subquery fragment (`where u.age > from x in ...`), not a
				// second source: the parser split the inner `from` into a
				// clause. Genuine second-`from` only follows from/selectMany.
				const prevType = ops.length > 0 ? (ops[ops.length - 1].type as string) : 'start'
				if (
					['where', 'orderby', 'select', 'group', 'join', 'groupJoin', 'leftJoin'].includes(
						prevType
					)
				)
					fail(
						index,
						kind,
						text,
						'subqueries (`from … select` inside an expression) are not supported — materialize with toArray() first, then query the rows'
					)
				// Third and later `from <v> in <outer>.<member>` chain as
				// `selectMany` (same as the second `from`); any other shape
				// still fails below (placeholder source, unknown member).
				const selParts = splitFromFragment(frag)
				if (!selParts) fail(index, kind, text, 'expected `from <var> in <outer>.<member>`')
				const srcIdx = sourcePlaceholderIndex(selParts.source)
				if (srcIdx !== null)
					fail(
						index,
						kind,
						text,
						'only the first `from` takes a ${...} source — later `from` must be `from <v> in <outer>.<member>` (selectMany)'
					)
				const mm = selParts.source
					.trim()
					.match(/^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)$/)
				if (!mm)
					fail(
						index,
						kind,
						text,
						'second `from` must be `from <v> in <outer>.<member>` (selectMany over a member)'
					)
				if (!rangeVars.has(mm[1])) fail(index, kind, text, `unknown range variable '${mm[1]}'`)
				if (selParts.rangeVar === mm[1] || rangeVars.has(selParts.rangeVar))
					fail(
						index,
						kind,
						text,
						`from variable '${selParts.rangeVar}' shadows a range variable — rename it`
					)
				if (lets.size > 0)
					fail(
						index,
						kind,
						text,
						'`let` before a second `from` is not supported — inline the `let` first, or materialize with toArray()'
					)
				if (joinPending)
					fail(
						index,
						kind,
						text,
						'`from` after a non-terminal `join` is not supported — project with `select` first'
					)
				if (groupIntoKey !== null)
					fail(
						index,
						kind,
						text,
						'`from` after `group ... into` is not supported — project with `select` first'
					)
				ops.push({
					type: 'selectMany',
					clauseIndex: index,
					text,
					rangeVar: selParts.rangeVar,
					outerVar: mm[1],
					member: mm[2],
				})
				rangeVars.add(selParts.rangeVar)
			}
			continue
		}
		if (kind === 'let') {
			if (selectSeen) fail(index, kind, text, 'no clause may follow the terminal `select`')
			const s = splitLetFragment(frag)
			if (!s) fail(index, kind, text, 'expected `let <name> = <expr>`')
			// Range-var collision alpha-renames the let (`name$1`, ...); later
			// mentions of the name resolve to the let (shadowing), so execution
			// and compile emission agree. Unparseable rhs stays a build error.
			const stored = freshLetName(s.name, rangeVars, lets)
			noMarkers(s.expr, index, kind)
			const expandedRhs = expandLetsFixpoint(applyLets(s.expr, lets), lets)
			if (expandedRhs === null)
				fail(index, kind, text, `let name '${s.name}' has a cyclic definition — rename it`)
			checkIdents(expandedRhs, rangeVars, lets, new Set(), index, kind)
			if (groupIntoKey !== null) {
				const usesGroup = [...rangeVars].some(
					(v) => v !== stored && mentionsIdent(expandedRhs as string, v)
				)
				if (usesGroup)
					fail(
						index,
						kind,
						text,
						'`let` may not reference a `group ... into` continuation — project with `select` first'
					)
			}
			lets.set(stored, `(${expandedRhs as string})`)
			if (stored !== s.name) letRenames.set(s.name, stored)
			ops.push({ type: 'let', clauseIndex: index, text, name: stored })
			continue
		}
		if (kind === 'where') {
			if (selectSeen) fail(index, kind, text, 'no clause may follow the terminal `select`')
			if (/\bfrom\b/.test(maskStrings(frag)))
				fail(
					index,
					kind,
					text,
					'subqueries (`from … select` inside an expression) are not supported — materialize with toArray() first'
				)
			ops.push({ type: 'where', clauseIndex: index, text })
			continue
		}
		if (kind === 'orderby') {
			if (selectSeen) fail(index, kind, text, 'no clause may follow the terminal `select`')
			if (lastGroupOp !== null)
				fail(
					index,
					kind,
					text,
					'`orderby` after `group` is not supported — order before the `group`, or project then order'
				)
			if (joinPending)
				fail(
					index,
					kind,
					text,
					'`orderby` between `join` and its `select` is not supported — project with `select` first'
				)
			const keys = splitOrderbyKeys(frag)
			if (keys.length === 0 || keys.some((k) => !k.key))
				fail(index, kind, text, 'expected `orderby <key> [ascending|descending] (, ...)`')
			ops.push({ type: 'orderby', clauseIndex: index, text, keys })
			continue
		}
		if (kind === 'join') {
			if (selectSeen) fail(index, kind, text, 'no clause may follow the terminal `select`')
			chainJoinCount++
			if (chainJoinCount > 1)
				fail(
					index,
					kind,
					text,
					'chained `join` over two prior range variables is not supported — chain `.join()` in method syntax'
				)
			if (joinPending)
				fail(
					index,
					kind,
					text,
					'chained `join` before the pending `join` selects is not supported — project with `select` first'
				)
			if (groupIntoKey !== null)
				fail(
					index,
					kind,
					text,
					'`join` after `group ... into` is not supported — project with `select` first'
				)
			const s = splitJoinFragment(frag)
			if (!s)
				fail(index, kind, text, 'expected `join <v> in ${src} on <ok> equals <ik> [into <g>]`')
			const srcIdx = sourcePlaceholderIndex(s.srcText)
			if (srcIdx === null)
				fail(index, kind, text, 'the `join` source must be exactly one ${...} placeholder')
			if (srcIdx >= values.length)
				fail(
					index,
					kind,
					text,
					`placeholder \${${srcIdx}} is out of range (${values.length} value(s) supplied)`
				)
			if (isSelectManyTarget(s.srcText))
				fail(
					index,
					kind,
					text,
					'join source must be a placeholder, not a member path — use second-`from` for member paths'
				)
			ops.push({
				type: s.intoVar ? 'groupJoin' : 'join',
				clauseIndex: index,
				text,
				rangeVar: s.rangeVar,
				srcIdx,
				outerKey: s.outerKey,
				innerKey: s.innerKey,
				intoVar: s.intoVar,
			})
			// Stash the outer scope var on the op: the executor's groupJoin
			// keeps `current` on the outer source until the terminal select.
			if (s.intoVar) (ops[ops.length - 1] as Record<string, unknown>).__outerVar = [...rangeVars][0]
			if (s.intoVar) {
				if ([...rangeVars].some((v) => v === s.intoVar))
					fail(index, kind, text, `join group name '${s.intoVar}' shadows a range variable`)
				pendingJoins.push({
					rangeVar: s.rangeVar,
					srcIdx,
					srcText: s.srcText,
					intoVar: s.intoVar,
					outerVar: [...rangeVars][0],
					outerKey: s.outerKey,
					innerKey: s.innerKey,
				})
				// `join … into g` does NOT consume the outer scope: C# keeps
				// the outer range variable visible until `select` (the group
				// rides `into g`). Track the alias so `where` between
				// `into` and `select` can tell outer refs from group refs.
			} else {
				rangeVars.add(s.rangeVar)
				joinPending = true
			}
			continue
		}
		if (kind === 'group') {
			if (selectSeen)
				fail(
					index,
					kind,
					text,
					'`select` before `group` is not supported — project after the `group` (e.g. `group u by u.dept into g select ...`), or chain `.groupBy()` in method syntax'
				)
			if (joinPending)
				fail(
					index,
					kind,
					text,
					'`group` after a non-terminal `join` is not supported — project with `select` first'
				)
			const s = splitGroupFragment(frag)
			if (!s) fail(index, kind, text, 'expected `group <elem> by <key> [into <g>]`')
			if (/\bfrom\b/.test(maskStrings(s.element)) || /\bfrom\b/.test(maskStrings(s.key)))
				fail(
					index,
					kind,
					text,
					'subqueries (`from … select` inside an expression) are not supported — materialize with toArray() first'
				)
			ops.push({
				type: 'group',
				clauseIndex: index,
				text,
				element: s.element,
				key: s.key,
				intoVar: s.intoVar,
				scopeVar: [...rangeVars][0] ?? null,
			})
			if (s.intoVar) {
				const cur = ops[ops.length - 1] as Record<string, unknown>
				// Post-`into` key-only filters push down onto these (see executeOps).
				groupIntoKey = {
					elem: s.element,
					key: s.key,
					scopeVar: (cur.scopeVar as string) ?? s.intoVar,
				}
				rangeVars.clear()
				rangeVars.add(s.intoVar)
				lastGroupOp = null
			} else {
				selectSeen = true
				lastGroupOp = ops[ops.length - 1] as unknown as Op
			}
			continue
		}
		if (kind === 'select') {
			if (selectSeen)
				fail(
					index,
					kind,
					text,
					'only one terminal `select` is allowed (use `into` continuations for follow-up queries)'
				)
			const intoSplit = splitTopLevelIntoSelect(frag)
			if (intoSplit) {
				selectSeen = false
				if (/\bfrom\b/.test(maskStrings(intoSplit[0])))
					fail(
						index,
						kind,
						text,
						'subqueries (`from … select` inside an expression) are not supported — materialize with toArray() first'
					)
				// `selectInto` projections normalize receiver form the same way
				// (the receiver still denotes a visible range variable here).
				const normalizedExpr = normalizeSelectFragment(
					intoSplit[0].trim(),
					visibleSelectVars(rangeVars, pendingJoins),
					index,
					kind,
					text
				)
				assertNoDuplicateOutputKeys(normalizedExpr, index, kind, text)
				ops.push({
					type: 'selectInto',
					clauseIndex: index,
					text,
					expr: normalizedExpr,
					intoVar: intoSplit[1].trim(),
				})
				if (
					!/^[A-Za-z_][A-Za-z0-9_]*$/.test(
						(ops[ops.length - 1] as Record<string, unknown>).intoVar as string
					)
				)
					fail(index, kind, text, 'expected `select <expr> into <g>`')
				const intoVar = (ops[ops.length - 1] as Record<string, unknown>).intoVar as string
				rangeVars.clear()
				rangeVars.add(intoVar)
				lastGroupOp = null
				// selectInto continuations compile via the chained-call shape
				// (see analyzeStructureInner); validation still passes here.
			} else {
				selectSeen = true
				if (joinPending) joinPending = false
				lastGroupOp = null
				// Receiver shorthand normalizes BEFORE let rewrites reach the
				// fragment, so bare `id` binds to `u.id` even when a let named
				// `id` exists (per spec, the projected `id` reads `u.id`).
				const normalized = normalizeSelectFragment(
					frag,
					visibleSelectVars(rangeVars, pendingJoins),
					index,
					kind,
					text
				)
				assertNoDuplicateOutputKeys(normalized, index, kind, text)
				ops.push({ type: 'select', clauseIndex: index, text, selectFrag: normalized })
			}
			continue
		}
		fail(index, kind, text, `unsupported clause`)
	}
	const lastOp = ops[ops.length - 1] as unknown as
		| { type: string; intoVar?: string | null; clauseIndex: number }
		| undefined
	if (lastOp?.type === 'group' && !lastOp.intoVar) {
		const text = clauses[clauses.length - 1].text
		fail(
			clauses[clauses.length - 1].index,
			clauses[clauses.length - 1].kind,
			text,
			'a terminal `group … by …` with no `select`/`into` is illegal in C# — add a terminal `select` (e.g. `group u by u.dept into g select { dept: g.key, n: g.count() }`)'
		)
	}
	if (!ops.some((o) => o.type === 'select' || o.type === 'selectInto')) {
		fail(
			clauses[clauses.length - 1].index,
			clauses[clauses.length - 1].kind,
			clauses[clauses.length - 1].text,
			'a query must end with `select` (continuations end with a terminal `select` too)'
		)
	}
	return {
		clauseCount: clauses.length,
		run() {
			const baseOp = ops.find((o) => o.type === 'base') as unknown as { srcIdx: number } | undefined
			const base = baseOp ? values[baseOp.srcIdx] : undefined
			return executeOps(base, ops, values, lets) as Queryable<Output>
		},
	}
}

/**
 * Provider-free, value-free structural analysis shared by validation and
 * compile emission. Runs the SAME clause splitter/sequence checks as
 * `desugar` over the full clause set: single or carried second `from`,
 * repeatable `where`, one `orderby`, `let`, `join`/`group`, continuations,
 * and terminal `select`. Returns null only for shapes outside the shared
 * language (member-path or placeholder sources beyond the base, group-into
 * joins, orderby after into) — every language-valid template analyzes, so
 * compile mode never falls back to the runtime tag for valid shapes.
 */
export function analyzeStructure(
	body: string,
	valuesLength: number,
	options: AnalyzeOptions = {}
): LqAnalysis | null {
	try {
		return analyzeStructureInner(body, valuesLength, options)
	} catch {
		// Any desugar validation error means: not statically analyzable.
		return null
	}
}

/**
 * Compile-mode diagnostic when analysis rejects a template. Analysis now
 * accepts every language-valid shape, so this only fires for language-
 * invalid templates that slipped past validation (which reports first) —
 * the message names the structural cause plus a rewrite hint.
 */
export function explainReadFallback(
	body: string,
	valuesLength: number,
	_options: AnalyzeOptions = {}
): string | null {
	void _options
	const fallback: { message: string } = { message: '' }
	try {
		const result = analyzeStructureInner(body, valuesLength, {}, fallback)
		if (result) return null
	} catch {
		return 'template is not statically analyzable in compile mode'
	}
	if (fallback.message) return fallback.message
	return 'template is not statically analyzable in compile mode'
}

/** NUL value-placeholder marker outside a whole-`in ${src}` source position.
 * Kept for documentation: value placeholders in expression position now emit
 * `.bind()` instead of gating compilation.
 */
function _hasValuePlaceholderOutsideSource(body: string): boolean {
	// Whole-source positions are exactly `in \0N\0`; strip them, then any
	// remaining marker is a value placeholder in expression position.
	const stripped = body.replace(/\bin\s+\0\d+\0/g, '')
	return /\0\d+\0/.test(stripped)
}

/**
 * Full structural analysis. Mirrors the `desugar` validation pass
 * clause-for-clause (same splitters, same order/scope rules), minus value
 * binding: no `in ${...}` arity checks, no expression evaluation. Anything
 * it accepts, `desugar` also accepts — the plugin double-checks by running
 * `desugar` with stub values, so emission never diverges from runtime.
 *
 * Value placeholders (`\0N\0`, e.g. `where u.age > ${min}`) always compile
 * now. Async: bare identifiers emit `.bind({ k })`, complex expressions
 * emit a global `const __vN = (expr)` + `.bind({ __vN })`, so bound
 * identifiers lower to `?` parameters on every provider exactly like inlined
 * literals. Sync: every placeholder hoists to a `const __vN = (expr)` (the
 * const itself is the evaluated-once snapshot) with NO `.bind` call — sync
 * never parses lambdas, so there is nothing for `bind`/freeze to do.
 * `flavor` selects the emit target: `'async'` (default) emits
 * `constructLqEmitWrite` + bare-`__from` chains; `'sync'` emits
 * `constructLqEmitWriteSync` + bare-`__from` chains (flavor `from`) for
 * sync bundles.
 */
export interface AnalyzeOptions {
	flavor?: 'async' | 'sync'
}

function analyzeStructureInner(
	body: string,
	valuesLength: number,
	_options: AnalyzeOptions = {},
	fallback?: { message: string }
): LqAnalysis | null {
	void _options
	const reject = (message: string): null => {
		if (fallback && !fallback.message) fallback.message = message
		return null
	}
	const parsed = parseLqBody(body, valuesLength)
	if (parsed.clauses.length === 0 || parsed.clauses[0].kind !== 'from') return null
	// Whole-body value expressions for the parse probe (index-aligned with
	// NUL markers). Bare identifiers mask to their own name (they emit
	// `.bind({ k })`, so they are bound — never free); complex expressions
	// mask to a `__vN` synthetic. `compileBody`'s emission reads the same
	// verbatim exprs via `splitPlaceholders`.
	const exprsForProbe = splitPlaceholders(body).exprs
	const rangeVars = new Set<string>()
	const lets: Record<string, string> = {}
	const pendingJoins: {
		intoVar: string
		outerVar: string
		rangeVar: string
		srcIdx: number
		outerKey: string
		innerKey: string
	}[] = []
	const ops: LqEmitOp[] = []
	let rangeVar = ''
	let sourceIndex = -1
	let fromCount = 0
	let selectSeen = false
	/** `group ... into g` seen with a later clause pending: key-pushdown/alias
	 * lowering is rejected by shared validation. `select ...
	 * into g` continuations (`where`, member `from`) emit as chained calls. */
	let groupIntoPending = false
	/** `select ... into` continuations seen (nested `into` chains supported). */
	let selectIntoCount = 0
	// Value placeholders (NUL) mask to valid identifiers for the parse probe:
	// bare-identifier placeholders mask to their own name (they emit
	// `.bind({ k })`, so they are bound — never free); complex expressions
	// mask to a `__vN` synthetic matching emission. Strict syntax check only
	// (no identifier discovery — the key comes from the placeholder index).
	const probeText = (frag: string): string =>
		frag.replace(/\0(\d+)\0/g, (_m, n) => {
			const raw = (exprsForProbe[Number(n)] ?? '0').trim()
			return /^[A-Za-z_][A-Za-z0-9_]*$/.test(raw) ? raw : `__v${n}`
		})
	const parseable = (frag: string): boolean => {
		try {
			parse(`(function(){ return (${probeText(frag)}); })`, { ecmaVersion: 2020 })
			return true
		} catch {
			return false
		}
	}
	const analysisRenames = new Map<string, string>()
	for (const rawClause of parsed.clauses) {
		const { index, kind } = rawClause
		void index
		const rawLetDef = kind === 'let' ? splitLetFragment(rawClause.text.trim()) : null
		const text =
			rawLetDef === null
				? applyLetRenames(rawClause.text, analysisRenames)
				: `${rawLetDef.name} = ${applyLetRenames(rawLetDef.expr, analysisRenames)}`
		const frag = text.trim()
		if (kind === 'from') {
			fromCount++
			if (selectSeen) return null
			const dif = matchDefaultIfEmpty(frag)
			if (dif) {
				if (pendingJoins.length === 0 || fromCount > 2 || rangeVars.size > 1) return null
				const j = pendingJoins[pendingJoins.length - 1]
				if (dif.groupVar !== j.intoVar) return null
				if (dif.defaultText !== null && !parseable(dif.defaultText)) return null
				// Left-join (`DefaultIfEmpty`) after a `select ... into`
				// continuation addresses the continuation rows directly (same as
				// the scalar/inner-join rebasing above): emission fuses the
				// pending groupJoin into a native left join with the stored keys.
				ops.push({
					type: 'leftJoin',
					rangeVar: dif.rangeVar,
					defaultText: dif.defaultText,
					outerVar: j.outerVar,
					innerVar: dif.rangeVar,
					// Inner-key binder: the JOIN's range var (mirrors runtime
					// `ikLambda`), not the DefaultIfEmpty var (bound at select).
					innerKeyVar: j.rangeVar,
					innerSrc: j.srcIdx,
					outerKey: j.outerKey,
					innerKey: j.innerKey,
				})
				rangeVars.add(dif.rangeVar)
				continue
			}
			const parts = splitFromFragment(frag)
			if (!parts) return null
			if (fromCount === 1) {
				const srcIdx = sourcePlaceholderIndex(parts.source)
				if (srcIdx === null || parts.source.trim() !== `\0${srcIdx}\0`) return null
				rangeVar = parts.rangeVar
				sourceIndex = srcIdx
				rangeVars.add(parts.rangeVar)
			} else {
				const selParts = splitFromFragment(frag)
				if (!selParts) return null
				if (sourcePlaceholderIndex(selParts.source) !== null) return null
				const mm = selParts.source
					.trim()
					.match(/^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)$/)
				if (!mm || !rangeVars.has(mm[1])) return null
				// Transparent carrier: when the outer variable stays live in a
				// later clause, mirror the runtime `selectMany` carry — emit
				// `selectMany(outer => (outer.member ?? []).map(inner => ({ __outer:
				// outer, <inner>: inner })))` so both scopes stay visible. The
				// `__carried` marker tells downstream probes + emission to read
				// `__pair.__outer` / `__pair.<inner>`. Plain member flattening (no
				// later outer use) keeps the existing op shape.
				// `let`-mediated outer uses (`let t = c.name ... select t`) also
				// keep the outer alive: expand defined lets into later clauses
				// before probing, mirroring the emission substitution.
				const laterExpanded = parsed.clauses.map((c) => ({
					text: expandLets(c.text, lets),
				}))
				const carried = outerUsedLater(laterExpanded, parsed.clauses.indexOf(rawClause), mm[1])
				ops.push({
					type: 'selectMany',
					rangeVar: selParts.rangeVar,
					outerVar: mm[1],
					member: mm[2],
					...(carried ? { __carried: true, __outerVar: mm[1], __innerVar: selParts.rangeVar } : {}),
				})
				rangeVars.add(selParts.rangeVar)
				if (carried) rangeVars.add('__pair')
			}
			continue
		}
		if (kind === 'let') {
			if (selectSeen) return null
			const s = splitLetFragment(frag)
			if (!s) return null
			const letsMap = new Map<string, string>(Object.entries(lets))
			const stored = freshLetName(s.name, rangeVars, letsMap)
			const expandedRhs = expandLetsFixpoint(applyLets(s.expr, letsMap), letsMap)
			if (expandedRhs === null || !parseable(expandedRhs)) return null
			lets[stored] = `(${expandedRhs})`
			if (stored !== s.name) analysisRenames.set(s.name, stored)
			ops.push({ type: 'let', name: stored })
			continue
		}
		if (kind === 'where') {
			if (selectSeen || !parseable(expandLets(frag, lets))) return null
			ops.push({ type: 'where', text: frag })
			continue
		}
		if (kind === 'join') {
			if (selectSeen) return null
			const s = splitJoinFragment(frag)
			if (!s) return null
			const srcIdx = sourcePlaceholderIndex(s.srcText)
			if (srcIdx === null || s.srcText.trim() !== `\0${srcIdx}\0`) return null
			if (isSelectManyTarget(s.srcText)) return null
			// Inner joins (incl. `join ... into g` groupJoin fused at the
			// terminal `select`) after a `select ... into` continuation
			// compile via the object-projection chain: the projected outer
			// rows are addressable under the into-alias on mem, and on knex
			// the `wrapSelfAsSubquery` path scopes the keys to the derived
			// alias (see KnexQueryable.join). `group ... into` keeps
			// runtime-only GROUP BY + JOIN semantics — reject with WHY.
			if (groupIntoPending)
				return reject(
					`\`join\` after a \`group ... into\` continuation keeps runtime-only grouping semantics — ` +
						`project with \`select\` first, or materialize with toArray()`
				)
			if (!parseable(expandLets(s.outerKey, lets)) || !parseable(expandLets(s.innerKey, lets)))
				return null
			// Scalar `select <expr> into a` joins address the scalar rows
			// directly (`on a equals ...`): the runtime path re-keys onto the
			// scalar continuation, and emission mirrors it — the key fragment
			// already scopes to the into-alias. No rebasing gate remains.
			ops.push({
				type: 'join',
				rangeVar: s.rangeVar,
				srcIndex: srcIdx,
				outerKey: s.outerKey,
				innerKey: s.innerKey,
				intoVar: s.intoVar,
				outerVar: [...rangeVars][0] ?? rangeVar,
			})
			if (s.intoVar) {
				if (rangeVars.has(s.intoVar)) return null
				pendingJoins.push({
					intoVar: s.intoVar,
					outerVar: [...rangeVars][0] ?? rangeVar,
					rangeVar: s.rangeVar,
					srcIdx,
					outerKey: s.outerKey,
					innerKey: s.innerKey,
				})
			} else {
				rangeVars.add(s.rangeVar)
			}
			continue
		}
		if (kind === 'group') {
			if (selectSeen) return null
			const s = splitGroupFragment(frag)
			if (!s || !parseable(expandLets(s.element, lets)) || !parseable(expandLets(s.key, lets)))
				return null
			ops.push({
				type: 'group',
				element: s.element,
				key: s.key,
				intoVar: s.intoVar,
				scopeVar: [...rangeVars][0] ?? rangeVar,
			})
			if (s.intoVar) {
				rangeVars.clear()
				rangeVars.add(s.intoVar)
				groupIntoPending = true
			} else {
				selectSeen = true
			}
			continue
		}
		if (kind === 'orderby') {
			// Double `orderby` keeps the last key list (replace semantics,
			// mirroring the runtime): drop the earlier `orderby` op. A second
			// `orderby` is still one clause -> one op, so the `clauses[k+1]`
			// indexing in `emitMethodCalls` stays aligned.
			if (selectSeen || ops.some((o) => o.type === 'select')) return null
			for (let i = ops.length - 1; i >= 0; i--) {
				if (ops[i].type === 'orderby') ops.splice(i, 1)
			}
			// `orderby` after an `into` continuation keeps runtime-only
			// ordering semantics (alias/aggregate lowering): fall back.
			if (groupIntoPending || selectIntoCount > 0) return null
			const keys = splitOrderbyKeys(frag)
			if (
				keys.length === 0 ||
				keys.some((k) => !k.key) ||
				keys.some((k) => !parseable(expandLets(k.key, lets)))
			)
				return null
			ops.push({ type: 'orderby', keys, text: frag })
			continue
		}
		if (kind === 'select') {
			if (selectSeen) return null
			const intoSplit = splitTopLevelIntoSelect(frag)
			if (intoSplit) {
				const expr = intoSplit[0].trim()
				const intoVar = intoSplit[1].trim()
				const normalizedExpr = normalizeSelectFragment(
					expr,
					new Set([...rangeVars, ...pendingJoins.flatMap((j) => [j.outerVar, j.intoVar])]),
					index,
					kind,
					text
				)
				try {
					assertNoDuplicateOutputKeys(normalizedExpr, index, kind, text)
				} catch {
					return null
				}
				if (
					!/^[A-Za-z_][A-Za-z0-9_]*$/.test(intoVar) ||
					!parseable(expandLets(normalizedExpr, lets))
				)
					return null
				selectSeen = false
				selectIntoCount++
				ops.push({ type: 'selectInto', expr: normalizedExpr, intoVar })
				rangeVars.clear()
				rangeVars.add(intoVar)
				// (selectIntoCount++ already applied above; groupInto untouched)
			} else {
				let normalized: string
				try {
					normalized = normalizeSelectFragment(
						frag,
						new Set([...rangeVars, ...pendingJoins.flatMap((j) => [j.outerVar, j.intoVar])]),
						index,
						kind,
						text
					)
					assertNoDuplicateOutputKeys(normalized, index, kind, text)
				} catch {
					return null
				}
				if (!parseable(expandLets(normalized, lets))) return null
				selectSeen = true
				ops.push({ type: 'select', selectFrag: normalized })
			}
			continue
		}
		return null
	}
	if (ops.length === 0) return null
	const last = ops[ops.length - 1]
	if (last.type !== 'select' && last.type !== 'group') return null
	if (sourceIndex < 0) return null
	return { rangeVar, sourceIndex, ops, lets, features: collectOpFeatures(ops) }
}

/** Expand `let` bindings textually (analysis copy of `applyLets`). */
function expandLets(fragment: string, lets: Record<string, string>): string {
	const map = new Map<string, string>(Object.entries(lets))
	return applyLets(fragment, map)
}

/**
 * Fresh `let` name on range-var collision (`name`, `name$1`, ...): first
 * candidate taken by neither the live range vars nor the defined lets.
 */
export function freshLetName(
	name: string,
	rangeVars: ReadonlySet<string>,
	lets: ReadonlyMap<string, string>
): string {
	if (!rangeVars.has(name) || lets.has(name)) return name
	let i = 1
	while (rangeVars.has(`${name}$${i}`) || lets.has(`${name}$${i}`)) i++
	return `${name}$${i}`
}

/**
 * Whole-body `let` fixpoint expansion: substitute defined lets into every rhs
 * until stable (order-independent use), then into `fragment`. Returns null
 * when names still resolve to a cycle (`a` -> `b` -> `a`) so callers fail
 * with their clause context instead of emitting a self-reference.
 */
export function expandLetsFixpoint(
	fragment: string,
	lets: ReadonlyMap<string, string>
): string | null {
	let out = fragment
	const cap = lets.size + 1
	for (let i = 0; i < cap; i++) {
		const next = applyLets(out, lets)
		if (next === out) return out
		out = next
	}
	return null
}

function wordChar(ch: string): boolean {
	return /[A-Za-z0-9_]/.test(ch)
}

/**
 * Apply pending `let` alpha-renames to a clause fragment (shadowing
 * semantics): bare mentions of a colliding name become the fresh name.
 * Marker-aware: NUL spans mask to spaces so acorn offsets stay aligned.
 */
export function applyLetRenames(fragment: string, renames: ReadonlyMap<string, string>): string {
	if (renames.size === 0) return fragment
	const masked = maskStrings(maskValuePlaceholders(fragment))
	let out = fragment
	// Edits computed on the masked text apply 1:1 to the original (same length).
	for (const [orig, fresh] of renames) {
		try {
			const ast = parse(`(${masked})`, { ecmaVersion: 2020 })
			type Edit = { start: number; end: number; text: string }
			const edits: Edit[] = []
			const walk = (node: unknown, parent: unknown): void => {
				if (node === null || typeof node !== 'object') return
				const n = node as Record<string, unknown>
				if (n.type === 'Identifier' && (n.name as string) === orig) {
					const par = parent as Record<string, unknown> | null
					const isMemberProp =
						par !== null &&
						par.type === 'MemberExpression' &&
						(par.property as unknown) === node &&
						(par.computed as unknown) !== true
					const isObjKey =
						par !== null &&
						par.type === 'Property' &&
						(par.key as unknown) === node &&
						(par.computed as unknown) !== true
					if (!isMemberProp && !isObjKey) {
						const id = n as unknown as { start: number; end: number }
						edits.push({ start: id.start, end: id.end, text: fresh })
					}
				}
				for (const v of Object.values(n)) {
					if (Array.isArray(v)) {
						for (const x of v) walk(x, node)
					} else if (v !== null && typeof v === 'object') walk(v, node)
				}
			}
			walk(ast, null)
			edits.sort((a, b) => b.start - a.start)
			for (const e of edits) out = out.slice(0, e.start - 1) + e.text + out.slice(e.end - 1)
		} catch {
			return fragment
		}
	}
	return out
}

/** Word-boundary identifier hit outside string literals. */
function mentionsIdent(frag: string, name: string): boolean {
	const masked = maskStrings(frag)
	for (let p = 0; p + name.length <= frag.length; p++) {
		if (
			frag.startsWith(name, p) &&
			(p === 0 || !wordChar(frag[p - 1])) &&
			(p + name.length >= frag.length || !wordChar(frag[p + name.length]))
		) {
			if (masked[p] !== ' ') return true
		}
	}
	return false
}

/** Replace bare `name` with `(replacement)` ( AST-safe: member uses untouched). */
function rewriteBareIdent(frag: string, name: string, replacement: string): string {
	try {
		const ast = parse(`(${frag})`, { ecmaVersion: 2020 })
		type Edit = { start: number; end: number; text: string }
		const edits: Edit[] = []
		const walk = (node: unknown, parent: unknown): void => {
			if (node === null || typeof node !== 'object') return
			const n = node as Record<string, unknown>
			if (n.type === 'Identifier' && (n.name as string) === name) {
				const p = parent as Record<string, unknown> | null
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
				if (!isMemberProp && !isObjKey) {
					const id = n as unknown as { start: number; end: number }
					edits.push({ start: id.start, end: id.end, text: `(${replacement})` })
				}
			}
			for (const v of Object.values(n)) {
				if (Array.isArray(v)) {
					for (const x of v) walk(x, node)
				} else if (v !== null && typeof v === 'object') walk(v, node)
			}
		}
		walk(ast, null)
		if (edits.length === 0) return frag
		edits.sort((a, b) => b.start - a.start)
		let out = frag
		for (const e of edits) {
			out = out.slice(0, e.start - 1) + e.text + out.slice(e.end - 1)
		}
		return out
	} catch {
		return frag
	}
}

/** Replace `obj.<prop>` prefixes with `newObj.<prop>` (string-safe). */
function rewriteMemberPrefix(frag: string, name: string, newObj: string): string {
	try {
		const ast = parse(`(${frag})`, { ecmaVersion: 2020 })
		type Edit = { start: number; end: number; text: string }
		const edits: Edit[] = []
		const walk = (node: unknown): void => {
			if (node === null || typeof node !== 'object') return
			const n = node as Record<string, unknown>
			if (
				n.type === 'MemberExpression' &&
				(n as unknown as { computed?: boolean }).computed !== true &&
				(n.object as Record<string, unknown> | undefined)?.type === 'Identifier' &&
				((n.object as Record<string, unknown>).name as string) === name &&
				(n.property as Record<string, unknown> | undefined)?.type === 'Identifier'
			) {
				const obj = n.object as unknown as { start: number }
				edits.push({ start: obj.start, end: obj.start + name.length, text: newObj })
			}
			for (const v of Object.values(n)) {
				if (Array.isArray(v)) {
					for (const x of v) walk(x)
				} else if (v !== null && typeof v === 'object') walk(v)
			}
		}
		walk(ast)
		if (edits.length === 0) return frag
		// acorn offsets index into `(${frag})` — shift by -1.
		edits.sort((a, b) => b.start - a.start)
		let out = frag
		for (const e of edits) {
			out = out.slice(0, e.start - 1) + e.text + out.slice(e.end - 1)
		}
		return out
	} catch {
		// Unparseable fragments fail later with the expression error.
		return frag
	}
}

/**
 * Transparent-identifier carry: after `from o in c.orders` with later outer
 * refs, rows are `{ __outer, <inner> }`. Rewrite outer/inner member + bare
 * refs onto the `__pair` scope (Array-only; Knex rejects selectMany earlier).
 */
function rewritePairFragment(frag: string, outerVar: string, innerVar: string): string {
	let out = rewriteMemberPrefix(frag, outerVar, '__pair.__outer')
	out = rewriteMemberPrefix(out, innerVar, `__pair.${innerVar}`)
	out = rewriteBareIdent(out, outerVar, '__pair.__outer')
	out = rewriteBareIdent(out, innerVar, `__pair.${innerVar}`)
	return out
}

/**
 * Group-key pushdown: `g.key` → `(keyExpr)` for `where` after
 * `group ... into g` (AST-safe). Returns null when the fragment references
 * the group any other way (bare `g`, `g.count()`, …) — those need HAVING.
 */
function rewriteGroupKeyRef(frag: string, alias: string, keyExpr: string): string | null {
	try {
		const ast = parse(`(${frag})`, { ecmaVersion: 2020 })
		type Edit = { start: number; end: number; text: string }
		const edits: Edit[] = []
		let bad = false
		const walk = (node: unknown): void => {
			if (node === null || typeof node !== 'object' || bad) return
			const n = node as Record<string, unknown>
			if (n.type === 'Identifier' && (n.name as string) === alias) {
				bad = true
				return
			}
			if (
				n.type === 'MemberExpression' &&
				(n as unknown as { computed?: boolean }).computed !== true &&
				(n.object as Record<string, unknown> | undefined)?.type === 'Identifier' &&
				((n.object as Record<string, unknown>).name as string) === alias
			) {
				const prop =
					(n.property as Record<string, unknown> | undefined)?.type === 'Identifier'
						? ((n.property as Record<string, unknown>).name as string)
						: null
				if (prop !== 'key') {
					bad = true
					return
				}
				const m = n as unknown as { start: number; end: number }
				edits.push({ start: m.start, end: m.end, text: `(${keyExpr})` })
				return
			}
			for (const v of Object.values(n)) {
				if (Array.isArray(v)) {
					for (const x of v) walk(x)
				} else if (v !== null && typeof v === 'object') walk(v)
			}
		}
		walk(ast)
		if (bad) return null
		if (edits.length === 0) return frag
		edits.sort((a, b) => b.start - a.start)
		let out = frag
		for (const e of edits) {
			out = out.slice(0, e.start - 1) + e.text + out.slice(e.end - 1)
		}
		return out
	} catch {
		return frag
	}
}

/** True when `name` appears as a bare identifier in any later clause. */
function outerUsedLater(clauses: { text: string }[], fromIdx: number, name: string): boolean {
	for (let i = fromIdx + 1; i < clauses.length; i++) {
		const masked = maskStrings(clauses[i].text)
		for (let p = 0; p + name.length <= clauses[i].text.length; p++) {
			if (
				clauses[i].text.startsWith(name, p) &&
				(p === 0 || !wordChar(clauses[i].text[p - 1])) &&
				(p + name.length >= clauses[i].text.length || !wordChar(clauses[i].text[p + name.length]))
			) {
				if (masked[p] !== ' ') return true
			}
		}
	}
	return false
}

/**
 * Module-global synthetic counter for complex placeholder emission
 * (`__vN`). Global — not per-queryable, not per-template — so two templates
 * in one file never collide. Monotonic within the process; output stability
 * is not promised (build artifact, not API). `__`-prefixed by construction so
 * range-var collision is impossible.
 */
let bindSyntheticCounter = 0

/** Reset the synthetic counter (tests only). */
export function resetBindSyntheticCounter(): void {
	bindSyntheticCounter = 0
}

/**
 * Emit the equivalent method-call chain for a statically analyzable
 * template. `exprs` are the verbatim `${...}` expressions from
 * `splitPlaceholders` (index-aligned with NUL markers). The base source
 * emits verbatim; every other placeholder splices verbatim inside its
 * fragment, so binding semantics match the runtime tag (expression
 * re-evaluated per call — the supported shape is pure value references).
 *
 * Returns the chain text (`from(...)...select(...)`); the caller (plugin)
 * owns imports and the call wrapper.
 */
export function emitMethodCalls(
	analysis: LqAnalysis,
	markedBody: string,
	exprs: string[],
	options: AnalyzeOptions = {}
): string {
	const sync = options.flavor === 'sync'
	const letsMap = new Map<string, string>(Object.entries(analysis.lets))
	/** All live names a bind key must not collide with: range vars + lets (async emission only). */
	const liveNames = new Set<string>([...collectRangeNames(analysis), ...Object.keys(analysis.lets)])
	/** Value-placeholder bindings: marker index → emitted bind key (async) or hoisted const (sync). */
	const bindKeys = new Map<number, string>()
	/** `const __vN = (expr)` prologues for complex placeholders (async) or every placeholder (sync), in order. */
	const bindPreludes: string[] = []
	const isBareIdentifier = (expr: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*$/.test(expr.trim())
	/**
	 * Emit key for a marker index. Async: bare identifiers bind under their own
	 * name, anything else under a `__vN` synthetic (range/`let` collisions
	 * rejected). Sync: every placeholder hoists to a `__vN` const — the const
	 * itself IS the snapshot (evaluated once), so no `.bind` call runs and the
	 * sync bundle never needs the `bind`/freeze machinery.
	 */
	const keyForMarker = (idx: number): string => {
		const existing = bindKeys.get(idx)
		if (existing) return existing
		const raw = (exprs[idx] ?? 'undefined').trim()
		let key: string
		if (!sync && isBareIdentifier(raw)) {
			key = raw
			if (liveNames.has(key))
				throw new Error(
					`lq: cannot compile template: value placeholder \${${idx}} binds '${key}' which collides with a range/let name — rename the range variable or the outer variable.`
				)
		} else {
			key = `__v${bindSyntheticCounter++}`
			bindPreludes.push(`const ${key} = (${exprs[idx] ?? 'undefined'})`)
		}
		bindKeys.set(idx, key)
		return key
	}
	/** Live transparent carriers: inner var + outer var still in scope via `__pair`. */
	const livePairs: { outer: string; inner: string }[] = []
	// The temporary identifier prefix must be absent from authored text,
	// including strings and property keys, not just range/let identifiers.
	let markerPrefix = '$mkr'
	while (markedBody.includes(markerPrefix)) markerPrefix += '$'
	const markerPattern = new RegExp(`${markerPrefix.replace(/\$/g, '\\$')}(\\d+)\\$`, 'g')
	const splice = (frag: string): string => {
		// AST rewrites (lets + pair scopes) choke on NUL markers (the acorn
		// parse probe fails and the fragment passes through unchanged): mask
		// markers to synthetic idents first, rewrite scopes, then resolve to
		// bind keys below. The fresh prefix prevents rewriting authored text;
		// the trailing delimiter keeps marker indexes unambiguous.
		let withPair = frag.replace(/\0(\d+)\0/g, (_m, n) => `${markerPrefix}${n}$`)
		withPair = applyLets(withPair, letsMap)
		for (const pr of livePairs) withPair = rewritePairFragment(withPair, pr.outer, pr.inner)
		const withLets = withPair
		return withLets.replace(markerPattern, (_m, n) => {
			const idx = Number(n)
			// Whole-source markers never reach expression splicing (the base
			// emits verbatim); guard anyway so a stray marker is loud.
			if (idx === analysis.sourceIndex)
				throw new Error(
					`lq: cannot compile template: source placeholder \${${idx}} in expression position — the first \`from\` source must be the whole \`in \${src}\`.`
				)
			return keyForMarker(idx)
		})
	}
	const r0 = analysis.rangeVar
	const baseExpr = exprs[analysis.sourceIndex]
	// Base is always wrapped: both `from` flavors are idempotent —
	// plain iterables become roots, existing queryables pass through
	// (no double-wrap). Reads use the `__emit` namespace too: `from` lives
	// in the CUD-free `emit-read` / `emit-read-sync` modules, so a read-only
	// bundle imports one namespace and never touches write machinery.
	const fromRef = '__emit.from'
	const parts: string[] = [`${fromRef}(${baseExpr})`]
	let scope: string[] = [r0]
	type EmitJoinStash = {
		mode: 'inner' | 'left' | 'groupJoin'
		outerVar: string
		midVar: string
		innerKeyVar?: string
		groupVar: string | null
		innerSrc: string | null
		ok: string | null
		ik: string | null
		leftOp?: Extract<LqEmitOp, { type: 'leftJoin' }>
	}
	let joinStash: EmitJoinStash | null = null
	const groupKeys: {
		keyFrag: string
		scopeVar: string
		intoVar: string | null
		having: string[]
	}[] = []
	const clauses = parseLqBody(markedBody, exprs.length).clauses
	for (let k = 0; k < analysis.ops.length; k++) {
		const op = analysis.ops[k]
		const clauseText = op.type === 'select' ? op.selectFrag : clauses[k + 1].text.trim()
		if (op.type === 'let') continue
		if (op.type === 'where') {
			const group = groupKeys[groupKeys.length - 1]
			if (group?.intoVar && scope[0] === group.intoVar) {
				const predicate = splice(op.text ?? clauseText)
				const keyOnly = rewriteGroupKeyRef(predicate, group.intoVar, group.keyFrag)
				if (keyOnly !== null) parts.push(`.where((${group.scopeVar}) => (${keyOnly}))`)
				else group.having.push(rewriteGroupFragment(predicate, group.intoVar))
				continue
			}
			parts.push(`.where((${scope[0]}) => (${splice(op.text ?? clauseText)}))`)
			continue
		}
		if (op.type === 'orderby') {
			const keys = splitOrderbyKeys(op.text ?? clauseText)
			keys.forEach((kk, ki) => {
				const method =
					ki === 0
						? kk.descending
							? 'orderByDescending'
							: 'orderBy'
						: kk.descending
							? 'thenByDescending'
							: 'thenBy'
				parts.push(`.${method}((${scope[0]}) => (${splice(kk.key)}))`)
			})
			continue
		}
		if (op.type === 'selectMany') {
			if ((op as unknown as Record<string, unknown>).__carried) {
				// Transparent carrier (mirrors runtime): flatten to `{ __outer,
				// <inner> }` pairs so later clauses see both scopes. `?? []`
				// preserves the runtime null/empty-member behavior.
				parts.push(
					`.selectMany((${op.outerVar}) => ((${op.outerVar}.${op.member} ?? []).map((${op.rangeVar}) => ({ __outer: ${op.outerVar}, ${op.rangeVar}: ${op.rangeVar} }))))`
				)
				scope = ['__pair']
				livePairs.push({ outer: op.outerVar, inner: op.rangeVar })
			} else {
				parts.push(`.selectMany((${op.outerVar}) => (${op.outerVar}.${op.member}))`)
				scope = [op.rangeVar]
			}
			continue
		}
		if (op.type === 'join') {
			const innerSrc = exprs[op.srcIndex]
			const ok = splice(op.outerKey)
			const ik = splice(op.innerKey)
			if (op.intoVar) {
				joinStash = {
					mode: 'groupJoin',
					outerVar: op.outerVar,
					midVar: op.rangeVar,
					groupVar: op.intoVar,
					innerSrc,
					ok,
					ik,
				}
				scope = [op.intoVar]
			} else {
				joinStash = {
					mode: 'inner',
					outerVar: op.outerVar,
					midVar: op.rangeVar,
					groupVar: null,
					innerSrc,
					ok,
					ik,
				}
				scope = ['__join']
			}
			continue
		}
		if (op.type === 'leftJoin') {
			const innerSrc = exprs[op.innerSrc]
			const ok = splice(op.outerKey)
			const ik = splice(op.innerKey)
			joinStash = {
				mode: 'left',
				outerVar: op.outerVar,
				midVar: op.innerVar,
				innerKeyVar: (op as unknown as { innerKeyVar?: string }).innerKeyVar ?? op.innerVar,
				groupVar: null,
				innerSrc,
				ok,
				ik,
			}
			scope = ['__join']
			continue
		}
		if (op.type === 'group') {
			const keyFrag = splice(op.key)
			groupKeys.push({ keyFrag, scopeVar: scope[0], intoVar: op.intoVar, having: [] })
			if (op.intoVar) {
				scope = [op.intoVar]
			} else {
				scope = ['__grouprow']
			}
			continue
		}
		if (op.type === 'selectInto') {
			const sel = splice(op.expr)
			livePairs.length = 0
			// Identity `select u into a` (bare range ref) is a scope rename:
			// emit no `.select()` so mem keeps its runtime shape and knex
			// keeps the base table addressable (a knex `.select(u => u)`
			// projects `u as value`, which breaks outer-key scoping).
			if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(op.expr.trim()) && op.expr.trim() === scope[0]) {
				scope = [op.intoVar]
				continue
			}
			parts.push(`.select((${scope[0]}) => (${sel}))`)
			scope = [op.intoVar]
			continue
		}
		if (op.type === 'select') {
			const sel = splice(clauseText)
			const pendingGroup = findPendingGroupOp(analysis.ops, k)
			if (pendingGroup) {
				const gk = groupKeys[groupKeys.length - 1]
				const alias = pendingGroup.intoVar ?? pendingGroup.scopeVar
				const rewritten = rewriteGroupAlias(sel, alias)
				parts.push(
					`.groupBy((${pendingGroup.scopeVar}) => (${gk.keyFrag}), (key, entries) => (${rewritten})${gk.having.length ? `, (key, entries) => (${gk.having.map((p) => `(${p})`).join(' && ')})` : ''})`
				)
				scope = ['__grouprow']
				continue
			}
			if (joinStash) {
				const st = joinStash
				joinStash = null
				if (st.mode === 'groupJoin' && st.groupVar) {
					parts.push(
						`.groupJoin(${st.innerSrc}, (${st.outerVar}) => (${st.ok}), (${st.midVar}) => (${st.ik}), (${st.outerVar}, ${st.groupVar}) => (${sel}))`
					)
					scope = ['__groupjoinrow']
					continue
				}
				if (
					(st.mode === 'inner' || st.mode === 'left') &&
					st.innerSrc !== null &&
					st.ok !== null &&
					st.ik !== null
				) {
					const modeArg = st.mode === 'left' ? `, 'left'` : ''
					const isObj = sel.trim().startsWith('{')
					const resultSel = isObj
						? `(${st.outerVar}, ${st.midVar}) => (${sel})`
						: `(${st.outerVar}, ${st.midVar}) => ({ __result: (${sel}) })`
					parts.push(
						`.join(${st.innerSrc}, (${st.outerVar}) => (${st.ok}), (${st.innerKeyVar ?? st.midVar}) => (${st.ik}), ${resultSel}${modeArg})`
					)
					if (!isObj) parts.push(`.select((r) => (r.__result))`)
					scope = ['__result']
					continue
				}
			}
			parts.push(`.select((${scope[0]}) => (${sel}))`)
			scope = ['__result']
			livePairs.length = 0
		}
	}
	const joined = parts.join('')
	if (bindKeys.size === 0) return joined
	// Sync: every placeholder already hoisted to a `__vN` const (the const is
	// the snapshot) — no `.bind` call, so the sync bundle never touches the
	// bind/freeze machinery. Async keeps `.bind({ k })` / `.bind({ __vN })`.
	if (sync) {
		const prelude = bindPreludes.join('; ')
		return `(() => { ${prelude}; return (${joined}); })()`
	}
	const names = [...bindKeys.values()]
	if (new Set(names).size !== names.length)
		throw new Error(
			'lq: cannot compile template: duplicate bind key after synthetic naming — this is a compiler bug.'
		)
	const head = `${fromRef}(${baseExpr})`
	const chain = `${head}.bind({ ${names.join(', ')} })${joined.slice(head.length)}`
	// Complex placeholders declare `const __vN = (expr)` prologues: wrap the
	// chain in an IIFE so the emission stays a single expression.
	if (bindPreludes.length === 0) return chain
	const prelude = bindPreludes.join('; ')
	return `(() => { ${prelude}; return (${chain}); })()`
}

/** All range-ish names a bind key must not collide with: range var, join/group scopes, into aliases. */
function collectRangeNames(analysis: LqAnalysis): string[] {
	const out = new Set<string>([analysis.rangeVar])
	for (const op of analysis.ops) {
		const o = op as unknown as Record<string, string | undefined>
		for (const f of ['rangeVar', 'outerVar', 'innerVar', 'intoVar', 'groupVar'] as const) {
			const v = o[f]
			if (typeof v === 'string' && v !== '' && !v.startsWith('__')) out.add(v)
		}
	}
	return [...out]
}

/** Nearest unconsumed `group` before select op `k`, mirroring `findPendingGroup`. */
function findPendingGroupOp(
	ops: LqEmitOp[],
	selectIdx: number
): Extract<LqEmitOp, { type: 'group' }> | null {
	for (let i = selectIdx - 1; i >= 0; i--) {
		const o = ops[i]
		if (o.type === 'group') return o
		if (o.type === 'select' || o.type === 'selectInto') break
	}
	return null
}

/** Rewrite `alias.key` → `key`, `alias.<agg>` → `entries.<agg>` for group selects. */
function rewriteGroupAlias(frag: string, alias: string): string {
	const out = frag
	const masked = maskStrings(out)
	let res = ''
	for (let i = 0; i < out.length; i++) {
		if (
			out.startsWith(alias, i) &&
			(i === 0 || !wordChar(out[i - 1])) &&
			out[i + alias.length] === '.' &&
			masked[i] !== ' '
		) {
			let j = i + alias.length + 1
			let prop = ''
			while (j < out.length && /[A-Za-z0-9_]/.test(out[j])) {
				prop += out[j]
				j++
			}
			res += prop === 'key' ? 'key' : `entries.${prop}`
			i = j - 1
			continue
		}
		res += out[i]
	}
	return res
}
function splitTopLevelIntoSelect(frag: string): [string, string] | null {
	const masked = maskStrings(frag)
	let dp = 0
	let db = 0
	let dbr = 0
	for (let i = 0; i < frag.length; i++) {
		if (masked[i] !== ' ') {
			const ch = masked[i]
			if (ch === '(') dp++
			else if (ch === ')') dp--
			else if (ch === '[') db++
			else if (ch === ']') db--
			else if (ch === '{') dbr++
			else if (ch === '}') dbr--
		}
		if (dp !== 0 || db !== 0 || dbr !== 0) continue
		if (
			frag.startsWith('into', i) &&
			(i === 0 || !/[A-Za-z0-9_]/.test(frag[i - 1])) &&
			(i + 4 >= frag.length || !/[A-Za-z0-9_]/.test(frag[i + 4]))
		) {
			return [frag.slice(0, i), frag.slice(i + 4)]
		}
	}
	return null
}

function providerOf(base: unknown): 'array' | 'knex' {
	if (Array.isArray(base)) return 'array'
	const b = base as Record<string, unknown>
	if (
		b !== null &&
		typeof b === 'object' &&
		(typeof (b as Record<string, unknown>).toSQL === 'function' ||
			typeof (b as Record<string, unknown>).toQueryPlan === 'function')
	) {
		return 'knex'
	}
	return 'array'
}

function executeOps(
	base: unknown,
	ops: Record<string, unknown>[],
	values: unknown[],
	lets: Map<string, string>
): unknown {
	let current: unknown = base
	let scope: string[] = []
	// active lets for textual expansion
	const activeLets = new Map(lets)
	const isArrayProvider = providerOf(baseForProvider(base, ops, values)) === 'array'
	void isArrayProvider
	for (const op of ops) {
		const type = op.type as string
		const clauseIndex = op.clauseIndex as number
		const text = op.text as string
		if (type === 'base') {
			const srcIdx = op.srcIdx as number
			const v = values[srcIdx]
			scope = [op.rangeVar as string]
			// Runtime mirrors compiled emission: both `from` flavors are
			// idempotent — queryables (sync or async) pass through to their
			// provider pipeline, any other iterable wraps via the flavor root.
			const vRec = v as Record<string, unknown> | null
			const isQ =
				vRec !== null &&
				(typeof vRec === 'object' || typeof vRec === 'function') &&
				typeof vRec.where === 'function' &&
				typeof vRec.select === 'function' &&
				typeof vRec.toArray === 'function'
			if (!isQ) {
				try {
					current = coreFrom(v as never)
				} catch (e) {
					fail(
						clauseIndex,
						'from',
						text,
						`source \${${srcIdx}} must be Entry[] | SubQueryable | Queryable (got ${describeValue(v)}): ${(e as Error).message}`
					)
				}
			} else {
				// Queryable base: keep the live pipeline (mem or remote);
				// `normalizeJoinInner`-style provider routing handles flavor.
				current = v
			}
			continue
		}
		if (type === 'let') continue
		if (type === 'where') {
			const rawFrag = inlinePlaceholders(text, values, clauseIndex, 'where')
			// groupInto continuation: key-only `where g.key …` pushes down to
			// the pre-group rows (WHERE, not HAVING). `current` is still the
			// pre-group source: the group op only stashes its lambdas.
			const groupOp = findGroupIntoOp(ops, op)
			if (groupOp) {
				const gk = groupOp.__groupInto as {
					elem: string
					key: string
					alias: string
					scopeVar: string
				}
				const expanded = applyLets(rawFrag, activeLets)
				const rewritten = rewriteGroupKeyRef(expanded, gk.alias, gk.key)
				if (rewritten === null) {
					const predicate = rewriteGroupFragment(expanded, gk.alias)
					checkIdents(
						predicate,
						new Set(['key', 'entries']),
						new Map(),
						new Set(),
						clauseIndex,
						'where'
					)
					try {
						parseGroupPredicate(makeLambda(['key', 'entries'], predicate) as never)
					} catch (e) {
						throw wrapParseError(e, clauseIndex, 'where', text)
					}
					const predicates = (groupOp.__having as string[] | undefined) ?? []
					predicates.push(predicate)
					groupOp.__having = predicates
					continue
				}
				const pair = carriedPairFor(ops, op)
				const scoped = pair ? rewritePairFragment(rewritten, pair.outer, pair.inner) : rewritten
				checkIdents(
					scoped,
					new Set(pair ? ['__pair'] : [gk.scopeVar]),
					activeLets,
					new Set(),
					clauseIndex,
					'where'
				)
				const preLambda = makeLambda([pair ? '__pair' : gk.scopeVar], scoped)
				try {
					parsePredicate(preLambda as (entry: never) => boolean)
				} catch {
					try {
						parseScalarLambda(preLambda as (entry: never) => unknown)
					} catch (e) {
						throw wrapParseError(e, clauseIndex, 'where', text)
					}
				}
				current = callWhere(current, preLambda, clauseIndex, text)
				continue
			}
			// pair-carry: `c.name` → `__pair.__outer.name`, `o.total` → `__pair.o.total`.
			const pair = carriedPairFor(ops, op)
			// `join … into g` keeps BOTH the outer var and the group alias
			// live until `select` (C#). A `where` in between must reference
			// only the outer var (group filters need HAVING: project first).
			const joinIntoOuter = joinIntoOuterFor(ops, op)
			if (joinIntoOuter) {
				const fragOuter = applyLets(rawFrag, activeLets)
				const intoAlias = (ops[ops.indexOf(op) - 1] as Record<string, unknown>).intoVar as string
				checkIdents(
					fragOuter,
					new Set([joinIntoOuter, intoAlias]),
					activeLets,
					new Set(),
					clauseIndex,
					'where'
				)
				if (mentionsIdent(fragOuter, intoAlias))
					fail(
						clauseIndex,
						'where',
						text,
						'`where` between `join ... into` and `select` runs on the outer scope — ' +
							'filter the group after the `select` (project with `select` first, or materialize with toArray() first)'
					)
				const outerLambda = makeLambda([joinIntoOuter], fragOuter)
				try {
					parsePredicate(outerLambda as (entry: never) => boolean)
				} catch (e) {
					throw wrapParseError(e, clauseIndex, 'where', text)
				}
				// groupJoin stashes `current` as {__groupJoinPending}: unwrap
				// the outer source, filter it, re-stash for the terminal select.
				const stash = (current as Record<string, unknown>)?.__groupJoinPending as unknown as
					| { current: unknown; realInner: unknown; ok: unknown; ik: unknown }
					| undefined
				if (stash) {
					const filtered = callWhere(stash.current, outerLambda, clauseIndex, text)
					;(op as Record<string, unknown>).__groupJoinFiltered = filtered
					current = { __groupJoinPending: { ...stash, current: filtered } }
				} else {
					current = callWhere(current, outerLambda, clauseIndex, text)
				}
				continue
			}
			const frag = applyLets(
				pair ? rewritePairFragment(rawFrag, pair.outer, pair.inner) : rawFrag,
				activeLets
			)
			const fragScope = pair ? ['__pair'] : scope
			checkIdents(frag, new Set(fragScope), activeLets, new Set(), clauseIndex, 'where')
			const lambda = makeLambda(
				fragScope.slice(0, 1).length === 1 ? [fragScope[0]] : fragScope,
				frag
			)
			try {
				parsePredicate(lambda as (entry: never) => boolean)
			} catch {
				// Scalar-continuation `where a > 25` (bare range var): the
				// core scalar parser accepts single identifiers. Knex compiles
				// scalar projections as `... as value`, so a post-projection
				// bare-identifier WHERE would address a missing column.
				try {
					parseScalarLambda(lambda as (entry: never) => unknown)
				} catch (e) {
					throw wrapParseError(e, clauseIndex, 'where', text)
				}
				if (providerOf(current) === 'knex') {
					throw wrapParseError(
						new Error(
							'scalar `select ... into` continuations need the filter before the projection on Knex ' +
								'(scalar projections alias to `value`): write `where` before the `select ... into`, or materialize with toArray() first'
						),
						clauseIndex,
						'where',
						text
					)
				}
			}
			current = callWhere(current, lambda, clauseIndex, text)
			continue
		}
		if (type === 'orderby') {
			const keys = op.keys as { key: string; descending: boolean }[]
			const groupOp = findGroupIntoOp(ops, op)
			const scalarContinuation = selectIntoAlias(ops, op)
			if (groupOp ?? scalarContinuation) {
				// Non-goal (no HAVING/alias-order lowering): name the rewrite.
				fail(
					clauseIndex,
					'orderby',
					text,
					'`orderby` after `... into` is not supported — order before the `into`, ' +
						'or project with `select` then order, or materialize with toArray() first'
				)
			}
			const pair = carriedPairFor(ops, op)
			const pairScope = pair ? ['__pair'] : scope
			keys.forEach((k, ki) => {
				const rawFrag = inlinePlaceholders(k.key, values, clauseIndex, 'orderby')
				const frag = applyLets(
					pair ? rewritePairFragment(rawFrag, pair.outer, pair.inner) : rawFrag,
					activeLets
				)
				checkIdents(frag, new Set(pairScope), activeLets, new Set(), clauseIndex, 'orderby')
				const lambda = makeLambda([pairScope[0]], frag)
				try {
					parseScalarLambda(lambda as (entry: never) => unknown)
				} catch (e) {
					throw wrapParseError(e, clauseIndex, 'orderby', text)
				}
				const method =
					ki === 0
						? k.descending
							? 'orderByDescending'
							: 'orderBy'
						: k.descending
							? 'thenByDescending'
							: 'thenBy'
				current = (current as Record<string, (...a: unknown[]) => unknown>)[method](lambda)
			})
			continue
		}
		if (type === 'selectMany') {
			const outerVar = op.outerVar as string
			const member = op.member as string
			const rangeVar = op.rangeVar as string
			if (!scope.includes(outerVar))
				fail(clauseIndex, 'from', text, `unknown range variable '${outerVar}'`)
			const laterUsesOuter = opsAfterUse(ops, op, scope[0])
			const paired = laterUsesOuter || pairCarryUsesOuter(ops, op, rangeVar)
			const selLambda = makeLambda([scope[0]], `${scope[0]}.${member}`)
			try {
				parseScalarLambda(selLambda as (entry: never) => unknown)
			} catch (e) {
				throw wrapParseError(e, clauseIndex, 'from', text)
			}
			if (providerOf(current) === 'knex') {
				fail(
					clauseIndex,
					'from',
					text,
					'second `from` (selectMany) is not supported on Knex — use `join` or materialize with toArray() first'
				)
			}
			if (paired) {
				// transparent-identifier carry: flatten while keeping the outer
				// alive — `selectMany(c => c.orders.map(o => ({__outer: c, o})))`.
				// Array-only (Knex rejects second-`from` above): the Array
				// provider executes lambdas natively, so `.map` needs only a
				// syntax check, not the compilable-expression validation.
				const carrySrc = `(${scope[0]}.${member} ?? []).map((${rangeVar}) => ({ __outer: ${scope[0]}, ${rangeVar}: ${rangeVar} }))`
				try {
					parse(`(${scope[0]}) => (${carrySrc})`, { ecmaVersion: 2020 })
				} catch (e) {
					throw wrapParseError(e, clauseIndex, 'from', text)
				}
				const carrySel = makeLambda([scope[0]], carrySrc)
				current = callSelectMany(current, carrySel, clauseIndex, text)
				scope = ['__pair']
				;(op as Record<string, unknown>).__carried = true
				;(op as Record<string, unknown>).__outerVar = outerVar
				;(op as Record<string, unknown>).__innerVar = rangeVar
			} else {
				current = callSelectMany(current, selLambda, clauseIndex, text)
				scope = [rangeVar]
			}
			continue
		}
		if (type === 'join' || type === 'groupJoin') {
			const rangeVar = op.rangeVar as string
			const srcIdx = op.srcIdx as number
			const rawOuter = inlinePlaceholders(op.outerKey as string, values, clauseIndex, 'join')
			const rawInner = inlinePlaceholders(op.innerKey as string, values, clauseIndex, 'join')
			const outerKeyFrag = applyLets(rawOuter, activeLets)
			const innerKeyFrag = applyLets(rawInner, activeLets)
			checkIdents(outerKeyFrag, new Set(scope), activeLets, new Set(), clauseIndex, 'join')
			noMarkers(outerKeyFrag, clauseIndex, 'join')
			noMarkers(innerKeyFrag, clauseIndex, 'join')
			// inner key may reference the new range var
			checkIdents(
				innerKeyFrag,
				new Set([...scope, rangeVar]),
				activeLets,
				new Set(),
				clauseIndex,
				'join'
			)
			const innerVal = values[srcIdx]
			const outerVar = scope[0]
			const okLambda = makeScopedLambda(outerVar, outerKeyFrag)
			const ikLambda = makeScopedLambda(rangeVar, innerKeyFrag)
			try {
				parseValue(okLambda as (entry: never) => unknown, 'outer')
			} catch (e) {
				throw wrapParseError(e, clauseIndex, 'join', text)
			}
			try {
				parseValue(ikLambda as (entry: never) => unknown, 'inner')
			} catch (e) {
				throw wrapParseError(e, clauseIndex, 'join', text)
			}
			if (type === 'join') {
				current = callJoin(current, innerVal, okLambda, ikLambda, 'inner', clauseIndex, text)
				scope = ['__join']
				;(op as Record<string, unknown>).__joinOuter = outerVar
				;(op as Record<string, unknown>).__joinInner = rangeVar
			} else {
				current = callGroupJoin(current, innerVal, okLambda, ikLambda, clauseIndex, text)
				// Outer scope stays live until `select` (C#): keep the outer
				// var alongside the group alias; the terminal select consumes
				// both via the fused groupJoin projection.
				scope = [op.intoVar as string]
				;(op as Record<string, unknown>).__groupJoinOuter = outerVar
				;(op as Record<string, unknown>).__groupJoinInner = rangeVar
				;(op as Record<string, unknown>).__groupJoinGroup = op.intoVar as string
			}
			continue
		}
		if (type === 'leftJoin') {
			// Unwrap a pending groupJoin stash: the real chainable is inside.
			const gjStash = (current as Record<string, unknown>)?.__groupJoinPending as unknown as
				| { current: unknown; realInner: unknown; ok: unknown; ik: unknown }
				| undefined
			if (gjStash) current = gjStash.current
			const j = op.join as {
				rangeVar: string
				srcIdx: number | null
				srcText: string
				intoVar: string | null
				outerVar: string
				outerKey: string
				innerKey: string
			}
			const rangeVar = op.rangeVar as string
			const innerVal = j.srcIdx !== null && j.srcIdx !== undefined ? values[j.srcIdx] : undefined
			const outerVar =
				scope[0] === '__join'
					? (((ops.find((o) => o.type === 'join') as Record<string, unknown> | undefined)
							?.__joinOuter as string) ?? j.outerVar)
					: scope[0]
			const okLambda = makeScopedLambda(
				j.outerVar ?? outerVar,
				applyLets(inlinePlaceholders(j.outerKey, values, clauseIndex, 'from'), activeLets)
			)
			const ikLambda = makeScopedLambda(
				j.rangeVar,
				applyLets(inlinePlaceholders(j.innerKey, values, clauseIndex, 'from'), activeLets)
			)
			current = callJoin(current, innerVal, okLambda, ikLambda, 'left', clauseIndex, text)
			scope = ['__join']
			;(op as Record<string, unknown>).__joinOuter = j.outerVar ?? outerVar
			;(op as Record<string, unknown>).__joinInner = rangeVar
			const dft = op.defaultText as string | null
			if (dft) {
				const dFrag = applyLets(inlinePlaceholders(dft, values, clauseIndex, 'from'), activeLets)
				;(op as Record<string, unknown>).__defaultText = dFrag
			}
			continue
		}
		if (type === 'group') {
			const rawElem = inlinePlaceholders(op.element as string, values, clauseIndex, 'group')
			const rawKey = inlinePlaceholders(op.key as string, values, clauseIndex, 'group')
			const pair = carriedPairFor(ops, op)
			const elemFrag = applyLets(
				pair ? rewritePairFragment(rawElem, pair.outer, pair.inner) : rawElem,
				activeLets
			)
			const keyFrag = applyLets(
				pair ? rewritePairFragment(rawKey, pair.outer, pair.inner) : rawKey,
				activeLets
			)
			const keyScope = pair ? ['__pair'] : scope
			const identScope = new Set(keyScope)
			checkIdents(elemFrag, identScope, activeLets, new Set(), clauseIndex, 'group')
			checkIdents(keyFrag, identScope, activeLets, new Set(), clauseIndex, 'group')
			const keyLambda = makeLambda([keyScope[0]], keyFrag)
			try {
				parseValue(keyLambda as (entry: never) => unknown)
			} catch (e) {
				throw wrapParseError(e, clauseIndex, 'group', text)
			}
			// element must reference scope (validated); keyLambda reuse for element when element is the range var
			const intoVar = op.intoVar as string | null
			// stash for select lowering
			;(op as Record<string, unknown>).__scope = [...keyScope]
			;(op as Record<string, unknown>).__keyLambda = keyLambda
			if (intoVar) {
				;(op as Record<string, unknown>).__groupInto = {
					elem: elemFrag,
					key: keyFrag,
					alias: intoVar,
					scopeVar: keyScope[0],
				}
			}
			// The real `groupBy` lowers at the terminal select; `current` keeps
			// the pre-group source on `current` (NOT wrapped) so post-`into`
			// key-only `where` still sees a `.where` chainable.
			;(op as Record<string, unknown>).__pendingCurrent = current
			if (intoVar) scope = [intoVar]
			continue
		}
		if (type === 'selectInto') {
			// `select <expr> into <g>`: project then reset scope to <g>.
			const exprFrag = applyLets(
				inlinePlaceholders(op.expr as string, values, clauseIndex, 'select'),
				activeLets
			)
			const pair = carriedPairFor(ops, op)
			const scopedFrag = pair ? rewritePairFragment(exprFrag, pair.outer, pair.inner) : exprFrag
			checkIdents(
				scopedFrag,
				new Set(pair ? ['__pair'] : scope),
				activeLets,
				new Set(),
				clauseIndex,
				'select'
			)
			current = applySelect(
				current,
				scopedFrag,
				pair ? ['__pair'] : scope,
				activeLets,
				clauseIndex,
				text,
				ops,
				op
			)
			scope = [op.intoVar as string]
			continue
		}
		if (type === 'select') {
			const groupOp = findPendingGroup(ops, op)
			if (groupOp) {
				current = applyGroupSelect(current, groupOp, op, values, activeLets, scope)
				scope = ['__grouprow']
				continue
			}
			// Structural pass already normalized receiver form into ordinary
			// object form (BEFORE let rewrites) and dup-checked; `text` stays
			// the original for diagnostics.
			const selectFrag = (op.selectFrag as string) ?? text
			const rawFrag = inlinePlaceholders(selectFrag, values, clauseIndex, 'select')
			const pair = carriedPairFor(ops, op)
			const exprFrag = applyLets(
				pair ? rewritePairFragment(rawFrag, pair.outer, pair.inner) : rawFrag,
				activeLets
			)
			current = applySelect(
				current,
				exprFrag,
				pair ? ['__pair'] : scope,
				activeLets,
				clauseIndex,
				'select',
				ops,
				op
			)
			scope = ['__result']
			continue
		}
		fail(clauseIndex, 'select', text, `unsupported clause`)
	}
	return current
}

function baseForProvider(
	base: unknown,
	ops: Record<string, unknown>[],
	values: unknown[]
): unknown {
	const b = ops.find((o) => o.type === 'base')
	if (!b) return base
	const v = values[(b as Record<string, unknown>).srcIdx as number]
	return v ?? base
}

/**
 * Nearest carried second-`from` (`__pair`) still live for this op: a
 * `selectMany` with `__carried` and no terminal select/selectInto after it.
 * Fragments addressing the outer/inner vars rewrite onto the pair scope.
 */
function carriedPairFor(
	ops: Record<string, unknown>[],
	cur: Record<string, unknown>
): { outer: string; inner: string } | null {
	const idx = ops.indexOf(cur)
	for (let i = idx - 1; i >= 0; i--) {
		const o = ops[i]
		if ((o.type as string) === 'select' || (o.type as string) === 'selectInto') return null
		if ((o.type as string) === 'selectMany' && (o as Record<string, unknown>).__carried)
			return {
				outer: (o as Record<string, unknown>).__outerVar as string,
				inner: (o as Record<string, unknown>).__innerVar as string,
			}
	}
	return null
}

function opsAfterUse(
	ops: Record<string, unknown>[],
	cur: Record<string, unknown>,
	outerVar: string
): boolean {
	const idx = ops.indexOf(cur)
	for (let i = idx + 1; i < ops.length; i++) {
		const o = ops[i]
		const t = (o.text as string) ?? ''
		const masked = maskStrings(t)
		let hit = false
		for (let p = 0; p + outerVar.length <= t.length; p++) {
			if (
				t.startsWith(outerVar, p) &&
				(p === 0 || !/[A-Za-z0-9_]/.test(t[p - 1])) &&
				(p + outerVar.length >= t.length || !/[A-Za-z0-9_]/.test(t[p + outerVar.length]))
			) {
				if (masked[p] !== ' ') {
					hit = true
					break
				}
			}
		}
		if (hit) return true
	}
	return false
}

/**
 * Pair-carry is also forced when the terminal `select` names the *inner*
 * variable while scope is still `<outer>`-only (`select { c: c.name, ... }`
 * with scope `c`): `opsAfterUse` sees the pre-carry scope only, so check
 * the select fragment for the inner var directly.
 */
function pairCarryUsesOuter(
	ops: Record<string, unknown>[],
	selectManyOp: Record<string, unknown>,
	innerVar: string
): boolean {
	const idx = ops.indexOf(selectManyOp)
	for (let i = idx + 1; i < ops.length; i++) {
		const o = ops[i]
		if ((o.type as string) !== 'select') continue
		if (mentionsIdent(((o.text as string) ?? '') as string, innerVar)) return true
	}
	return false
}

function describeValue(v: unknown): string {
	if (v === null) return 'null'
	if (Array.isArray(v)) return `Array(${(v as unknown[]).length})`
	return typeof v
}

function callWhere(current: unknown, lambda: unknown, clauseIndex: number, text: string): unknown {
	try {
		return (current as Record<string, (...a: unknown[]) => unknown>).where(lambda as never)
	} catch (e) {
		throw wrapParseError(e, clauseIndex, 'where', text)
	}
}

function callSelect(current: unknown, lambda: unknown, clauseIndex: number, text: string): unknown {
	// group-pending marker passes through selectMany tuples etc.
	if ((current as Record<string, unknown>)?.__groupPending) {
		throw new LqSyntaxError(
			clauseIndex,
			'select',
			text,
			`lq: clause ${clauseIndex} (select) internal group state leaked — this is a provider bug`
		)
	}
	try {
		return (current as Record<string, (...a: unknown[]) => unknown>).select(lambda as never)
	} catch (e) {
		throw wrapParseError(e, clauseIndex, 'select', text)
	}
}

function callSelectMany(
	current: unknown,
	lambda: unknown,
	clauseIndex: number,
	text: string
): unknown {
	try {
		const sync = (current as { syncQueryable?: unknown }).syncQueryable ?? current
		return (sync as Record<string, (...a: unknown[]) => unknown>).selectMany(lambda as never)
	} catch (e) {
		throw wrapParseError(e, clauseIndex, 'from', text)
	}
}

function callJoin(
	current: unknown,
	innerVal: unknown,
	ok: unknown,
	ik: unknown,
	mode: string,
	clauseIndex: number,
	text: string
): unknown {
	const realInner = normalizeJoinInner(innerVal, clauseIndex, text)
	try {
		// join result selector is fused later at `select` (single-statement SQL).
		// stash keys + inner for the select step; keep `current` chainable.
		const stashed = { __joinPending: { current, realInner, ok, ik, mode } }
		return stashed
	} catch (e) {
		throw wrapParseError(e, clauseIndex, 'join', text)
	}
}

function callGroupJoin(
	current: unknown,
	innerVal: unknown,
	ok: unknown,
	ik: unknown,
	clauseIndex: number,
	text: string
): unknown {
	const realInner = normalizeJoinInner(innerVal, clauseIndex, text)
	const stashed = { __groupJoinPending: { current, realInner, ok, ik } }
	return stashed
}

function normalizeJoinInner(innerVal: unknown, clauseIndex: number, text: string): unknown {
	if (typeof innerVal === 'string') return innerVal
	const rec = innerVal as Record<string, unknown> | null
	const isQ =
		rec !== null &&
		(typeof rec === 'object' || typeof rec === 'function') &&
		typeof rec.where === 'function' &&
		typeof rec.select === 'function' &&
		typeof rec.toArray === 'function'
	// Queryables pass through to the provider pipeline; plain iterables
	// pass through too — every provider's join/groupJoin/set-op already
	// accepts `IterableRoot` inners (`toRows`/`materializeOther`). Only
	// reject non-iterable, non-queryable values here.
	if (isQ) return innerVal
	if (
		innerVal != null &&
		typeof (innerVal as Iterable<unknown>)[Symbol.iterator] === 'function' &&
		typeof innerVal !== 'string'
	)
		return innerVal
	fail(
		clauseIndex,
		'join',
		text,
		`join source must be Entry[] | table-name | Queryable (got ${describeValue(innerVal)})`
	)
	throw new Error('unreachable')
}

function makeScopedLambda(param: string, frag: string): (...args: never[]) => unknown {
	return makeLambda([param], frag)
}

function findPendingGroup(
	ops: Record<string, unknown>[],
	selectOp: Record<string, unknown>
): Record<string, unknown> | null {
	const idx = ops.indexOf(selectOp)
	for (let i = idx - 1; i >= 0; i--) {
		if (ops[i].type === 'group' && !(ops[i] as Record<string, unknown>).__consumed)
			return ops[i] as Record<string, unknown>
		if (ops[i].type === 'select' || ops[i].type === 'selectInto') break
	}
	return null
}

/**
 * Outer var of the nearest preceding `join … into g` still live for this op
 * (the groupJoin fused at the terminal select, so `current` is the outer
 * source). Null when no such join is pending.
 */
function joinIntoOuterFor(
	ops: Record<string, unknown>[],
	cur: Record<string, unknown>
): string | null {
	const idx = ops.indexOf(cur)
	for (let i = idx - 1; i >= 0; i--) {
		const o = ops[i]
		if ((o.type as string) === 'select' || (o.type as string) === 'selectInto') return null
		if ((o.type as string) === 'groupJoin')
			return (o as Record<string, unknown>).__outerVar as string
	}
	return null
}

/**
 * Nearest preceding `select <expr> into g` whose continuation scope is still
 * live for this op (no terminal `select` in between consumed it).
 */
function selectIntoAlias(
	ops: Record<string, unknown>[],
	cur: Record<string, unknown>
): string | null {
	const idx = ops.indexOf(cur)
	for (let i = idx - 1; i >= 0; i--) {
		const o = ops[i]
		if (o.type === 'select') return null
		if (o.type === 'selectInto') return (o as Record<string, unknown>).intoVar as string
	}
	return null
}

/**
 * Nearest preceding `group ... into g` whose `into` scope is still live for
 * this op (no `select`/`selectInto` in between consumed it).
 */
function findGroupIntoOp(
	ops: Record<string, unknown>[],
	cur: Record<string, unknown>
): Record<string, unknown> | null {
	const idx = ops.indexOf(cur)
	for (let i = idx - 1; i >= 0; i--) {
		const o = ops[i]
		if (o.type === 'select' || o.type === 'selectInto') return null
		if (o.type === 'group' && (o as Record<string, unknown>).intoVar)
			return o as Record<string, unknown>
	}
	return null
}

function applySelect(
	current: unknown,
	exprFragRaw: string,
	scope: string[],
	_lets: Map<string, string>,
	clauseIndex: number,
	text: string,
	ops: Record<string, unknown>[],
	_selectOp: Record<string, unknown>
): unknown {
	const exprFrag = exprFragRaw.trim()
	// join-pending fusion: `join ... select <expr>` becomes one join call
	const joinPending =
		((current as Record<string, unknown>)?.__joinPending as unknown as
			| { current: unknown; realInner: unknown; ok: unknown; ik: unknown; mode: string }
			| undefined) ?? null
	// groupJoin-pending fusion
	const gjPending = (current as Record<string, unknown>)?.__groupJoinPending
		? (
				current as {
					__groupJoinPending: { current: unknown; realInner: unknown; ok: unknown; ik: unknown }
				}
			).__groupJoinPending
		: null
	if (gjPending) {
		const joinOp = [...ops].reverse().find((o) => (o as Record<string, unknown>).__groupJoinGroup)
		const groupVar = ((joinOp as Record<string, unknown> | undefined)?.intoVar as string) ?? 'g'
		const outerVar =
			((joinOp as Record<string, unknown> | undefined)?.__groupJoinOuter as string) ?? scope[0]
		const innerVar =
			((joinOp as Record<string, unknown> | undefined)?.__groupJoinInner as string) ?? 'i'
		const rewritten = rewriteFragment(exprFrag, scope, {
			__outer: outerVar,
			__group: groupVar,
			__inner: innerVar,
		})
		checkIdents(
			rewritten,
			new Set([outerVar, groupVar]),
			new Map(),
			new Set(),
			clauseIndex,
			'select'
		)
		const selSrc = `(${outerVar}, ${groupVar}) => (${rewritten})`
		let selector: unknown
		try {
			// eslint-disable-next-line @typescript-eslint/no-implied-eval
			selector = new Function(`return (${selSrc});`)()
			parseGroupJoinResult(selector as (o: unknown, g: unknown) => unknown)
		} catch (e) {
			throw wrapParseError(e, clauseIndex, 'select', text)
		}
		try {
			return (gjPending.current as Record<string, (...a: unknown[]) => unknown>).groupJoin(
				gjPending.realInner as never,
				gjPending.ok as never,
				gjPending.ik as never,
				selector as never
			)
		} catch (e) {
			throw wrapParseError(e, clauseIndex, 'select', text)
		}
	}
	if (joinPending) {
		const jp = joinPending as unknown as {
			current: unknown
			realInner: unknown
			ok: unknown
			ik: unknown
			mode: string
		}
		const joinOp = [...ops].reverse().find((o) => (o as Record<string, unknown>).__joinOuter)
		const outerVar =
			((joinOp as Record<string, unknown> | undefined)?.__joinOuter as string) ?? scope[0]
		const innerVar = ((joinOp as Record<string, unknown> | undefined)?.__joinInner as string) ?? 'i'
		const rewritten = rewriteFragment(exprFrag, scope, { __outer: outerVar, __inner: innerVar })
		checkIdents(
			rewritten,
			new Set([outerVar, innerVar]),
			new Map(),
			new Set(),
			clauseIndex,
			'select'
		)
		// bare range var after join has no single-row shape — reject explicitly
		if (rewritten.trim() === outerVar || rewritten.trim() === innerVar) {
			fail(
				clauseIndex,
				'select',
				text,
				`bare range variable '${rewritten.trim()}' after join has no single-row shape — project an object or scalar (e.g. select { ... })`
			)
		}
		const isObjLiteral = rewritten.trim().startsWith('{')
		const selSrc = isObjLiteral
			? `(${outerVar}, ${innerVar}) => (${rewritten})`
			: `(${outerVar}, ${innerVar}) => ({ __result: (${rewritten}) })`
		let selector: unknown
		try {
			// eslint-disable-next-line @typescript-eslint/no-implied-eval
			selector = new Function(`return (${selSrc});`)()
			parseJoinResult(selector as (o: unknown, i: unknown) => unknown)
		} catch (e) {
			throw wrapParseError(e, clauseIndex, 'select', text)
		}
		let joined: unknown
		try {
			joined = (jp.current as Record<string, (...a: unknown[]) => unknown>).join(
				jp.realInner as never,
				jp.ok as never,
				jp.ik as never,
				selector as never,
				jp.mode as never
			)
		} catch (e) {
			throw wrapParseError(e, clauseIndex, 'select', text)
		}
		if (isObjLiteral) return joined
		// unwrap __result wrapper
		const unwrap = makeLambda(['r'], `r.__result`)
		try {
			parseScalarLambda(unwrap as (entry: never) => unknown)
		} catch (e) {
			throw wrapParseError(e, clauseIndex, 'select', text)
		}
		return callSelect(joined, unwrap, clauseIndex, text)
	}
	// bare range variable: identity select — no-op (keeps chain lazy, no parse needed)
	if (isBareRangeRef(exprFrag, new Set(scope))) {
		return current
	}
	// tuple-carry unwrap: scope __pair with {__outer, <inner>} shape
	if (scope[0] === '__pair') {
		const rewritten = rewriteFragment(exprFrag, ['__pair'], {})
		checkIdents(rewritten, new Set(['__pair']), new Map(), new Set(), clauseIndex, 'select')
		const lambda = makeLambda(['__pair'], rewritten)
		try {
			parseScalarLambda(lambda as (entry: never) => unknown)
			parseObject(lambda as (entry: never) => unknown)
		} catch {
			/* scalar-or-object checked below by provider call */
		}
		try {
			return callSelect(current, lambda, clauseIndex, text)
		} catch (e) {
			throw wrapParseError(e, clauseIndex, 'select', text)
		}
	}
	// normal single-var select
	const rewritten = rewriteFragment(exprFrag, scope, {})
	checkIdents(rewritten, new Set([scope[0]]), new Map(), new Set(), clauseIndex, 'select')
	if (isBareRangeRef(rewritten, new Set([scope[0]]))) return current
	const lambda = makeLambda([scope[0]], rewritten)
	// validate: object literal → parseObject, else scalar
	const trimmedFrag = rewritten.trim()
	if (trimmedFrag.startsWith('{')) {
		try {
			parseObject(lambda as (entry: never) => Record<string, unknown>)
		} catch (e) {
			throw wrapParseError(e, clauseIndex, 'select', text)
		}
	} else {
		try {
			parseScalarLambda(lambda as (entry: never) => unknown)
		} catch (e) {
			throw wrapParseError(e, clauseIndex, 'select', text)
		}
	}
	try {
		return callSelect(current, lambda, clauseIndex, text)
	} catch (e) {
		throw wrapParseError(e, clauseIndex, 'select', text)
	}
}

function applyGroupSelect(
	current: unknown,
	groupOp: Record<string, unknown>,
	selectOp: Record<string, unknown>,
	values: unknown[],
	lets: Map<string, string>,
	_scope: string[]
): unknown {
	const clauseIndex = selectOp.clauseIndex as number
	const text = selectOp.text as string
	const pending =
		(groupOp as Record<string, unknown>).__pendingCurrent !== undefined
			? {
					// `current` (not the stale stash): post-`into` key-only
					// `where` narrows the pre-group rows before grouping.
					current,
					keyLambda: (groupOp as Record<string, unknown>).__keyLambda as unknown,
					scope: ((groupOp as Record<string, unknown>).__scope as string[]) ?? _scope,
				}
			: null
	if (!pending) throw wrapParseError(new Error('group state missing'), clauseIndex, 'select', text)
	const gscope = pending.scope
	const keyLambda = pending.keyLambda
	// The `into g` var (or the pre-group range var for terminal groups) addresses
	// the group: `g.key` → `key`, `g.count()` → `entries.count()` (see rewriteGroupFragment).
	const intoVar = (groupOp as Record<string, unknown>).intoVar as string | null | undefined
	const groupAlias = typeof intoVar === 'string' && intoVar !== '' ? intoVar : gscope[0]
	const rawFrag0 = applyLets(
		inlinePlaceholders(
			(selectOp.selectFrag as string) ?? (selectOp.text as string),
			values,
			clauseIndex,
			'select'
		),
		lets
	)
	const rewritten0 = rawFrag0.trim()
	// Scalar group projection (`select g.key`) has no groupBy-result shape:
	// project an object (`select { k: g.key }`) or materialize first.
	if (!rewritten0.startsWith('{'))
		throw wrapParseError(
			new Error(
				'scalar group projection is not supported: project an object literal (e.g. select { k: g.key }) or materialize with toArray() first'
			),
			clauseIndex,
			'select',
			text
		)
	const rewritten = rewriteGroupFragment(rawFrag0, groupAlias)
	checkIdents(rewritten, new Set(['key', 'entries']), new Map(), new Set(), clauseIndex, 'select')
	const selSrc = `(key, entries) => (${rewritten})`
	let selector: unknown
	try {
		// eslint-disable-next-line @typescript-eslint/no-implied-eval
		selector = new Function(`return (${selSrc});`)()
		parseGroupResult(selector as (k: unknown, entries: unknown) => unknown)
	} catch (e) {
		throw wrapParseError(e, clauseIndex, 'select', text)
	}
	;(groupOp as Record<string, unknown>).__consumed = true
	try {
		return (pending.current as Record<string, (...a: unknown[]) => unknown>).groupBy(
			keyLambda as never,
			selector as never,
			(groupOp.__having as string[] | undefined)?.length
				? makeLambda(
						['key', 'entries'],
						(groupOp.__having as string[]).map((p) => `(${p})`).join(' && ')
					)
				: undefined
		)
	} catch (e) {
		throw wrapParseError(e, clauseIndex, 'select', text)
	}
}

function rewriteGroupFragment(frag: string, alias: string): string {
	// AST-safe: `g.count()` → `entries.count()`, `g.key` → `key`;
	// a bare `g` (Identifier) is left for checkIdents to reject.
	try {
		const ast = parse(`(${frag})`, { ecmaVersion: 2020 })
		type Edit = { start: number; end: number; text: string }
		const edits: Edit[] = []
		const walk = (node: unknown): void => {
			if (node === null || typeof node !== 'object') return
			const n = node as Record<string, unknown>
			if (
				n.type === 'MemberExpression' &&
				(n as unknown as { computed?: boolean }).computed !== true &&
				(n.object as Record<string, unknown> | undefined)?.type === 'Identifier' &&
				((n.object as Record<string, unknown>).name as string) === alias
			) {
				const prop =
					(n.property as Record<string, unknown> | undefined)?.type === 'Identifier'
						? ((n.property as Record<string, unknown>).name as string)
						: null
				const m = n as unknown as { start: number; end: number }
				if (prop === 'key') edits.push({ start: m.start, end: m.end, text: 'key' })
				else if (prop !== null)
					edits.push({
						start: (n.object as unknown as { start: number }).start,
						end: (n.object as unknown as { start: number }).start + alias.length,
						text: 'entries',
					})
				for (const v of Object.values(n)) {
					if (Array.isArray(v)) {
						for (const x of v) walk(x)
					} else if (v !== null && typeof v === 'object') walk(v)
				}
				return
			}
			for (const v of Object.values(n)) {
				if (Array.isArray(v)) {
					for (const x of v) walk(x)
				} else if (v !== null && typeof v === 'object') walk(v)
			}
		}
		walk(ast)
		if (edits.length === 0) return frag
		edits.sort((a, b) => b.start - a.start)
		let out = frag
		for (const e of edits) {
			out = out.slice(0, e.start - 1) + e.text + out.slice(e.end - 1)
		}
		return out
	} catch {
		return frag
	}
}

function rewriteFragment(frag: string, scope: string[], mapping: Record<string, string>): string {
	const out = frag
	// tuple-carry: `outerVar.` → `__pair.__outer.`, `innerVar.` → `__pair.<inner>.` when scope is __pair
	if (scope[0] === '__pair') {
		// mapping carried via op extras would be needed; generic: `x.` → `__pair.x.`? handled by caller lambdas.
		return out
	}
	// join scope: `__join` means later fragments reference outer/inner vars;
	// the terminal select is fused, so no post-join fragments except select. Keep identity.
	for (const [from, to] of Object.entries(mapping)) {
		if (from === '__outer' || from === '__inner' || from === '__group') continue
		void from
		void to
	}
	// explicit outer/inner rename mapping: replace `outerVar.` with mapped name when present
	if (mapping.__outer || mapping.__inner || mapping.__group) {
		const pairs: [string, string][] = []
		// scope vars are the *use-site* names; mapping gives canonical lambda param names.
		// callers pass rewritten already; nothing to do.
		void pairs
	}
	// generic member-prefix rewrite for fused join/group selects is done by callers via selSrc params; here handle `outerVar.` → `outerVar.` identity (no-op).
	return out
}

function wrapParseError(
	e: unknown,
	clauseIndex: number,
	kind: string,
	fragment: string
): LqSyntaxError {
	if (e instanceof LqSyntaxError) return e
	const msg = (e as Error)?.message ?? String(e)
	if (/free identifier|Unsupported free identifier/i.test(msg)) {
		const m = msg.match(/'(\w+)'/)
		return new LqSyntaxError(
			clauseIndex,
			kind,
			fragment,
			`lq: clause ${clauseIndex} (${kind}) unknown range variable '${m?.[1] ?? '?'}' — ${msg}: \`${fragment.trim()}\``
		)
	}
	return new LqSyntaxError(
		clauseIndex,
		kind,
		fragment,
		`lq: clause ${clauseIndex} (${kind}) ${msg}: \`${fragment.trim()}\``
	)
}

/**
 * Shared parsed static analysis for the editor without query execution
 * (optimise-lq-langserv 4.1/4.2): validate clause syntax, identifier scope,
 * expression grammar, and write structure without constructing runtime
 * query plans or invoking stores, and without evaluating user interpolation
 * expressions. Uses the same message constructors (`fail`) and the same
 * structural splits. Valid-but-uncompilable shapes stay valid.
 */
export function validateStaticAnalysis(body: string, valuesLength: number): { clauses: number } {
	const parsed = parseLqBody(body, valuesLength)
	const clauses = parsed.clauses
	if (parsed.maxPlaceholder >= valuesLength) {
		throw new LqSyntaxError(
			clauses.length,
			'select',
			'',
			`lq: template references \${${parsed.maxPlaceholder}} but only ${valuesLength} value(s) were supplied`
		)
	}
	const firstKind: string | undefined = clauses[0]?.kind
	if (firstKind === 'update' || firstKind === 'delete' || firstKind === 'insert') {
		validateStaticWriteTemplate(body, valuesLength)
		return { clauses: clauses.length }
	}
	desugarStaticProbe(body, valuesLength)
	return { clauses: clauses.length }
}
function makeLambdaStatic(paramNames: string[], bodyText: string): (...args: never[]) => unknown {
	const masked = bodyText.replace(/\0(\d+)\0/g, (m) => '0'.repeat(m.length))
	const src = `(${paramNames.join(', ')}) => (${masked})`
	return new Function(`return (${src});`)() as (...args: never[]) => unknown
}
/** Parse-gate mirroring the runtime `parsePredicate` check for where fragments (no execution). */
function probePredicate(
	fragment: string,
	scopeVars: ReadonlySet<string>,
	clauseIndex: number,
	kind: string,
	text: string
): void {
	const masked = fragment.replace(/\0(\d+)\0/g, (m) => '0'.repeat(m.length))
	const scope = [...scopeVars]
	const params = scope.length > 0 ? [scope[0]] : ['__row']
	try {
		parsePredicate(makeLambdaStatic(params, masked) as (entry: never) => boolean)
		return
	} catch {
		/* fall through to scalar */
	}
	try {
		parseScalarLambda(makeLambdaStatic(params, masked) as (entry: never) => unknown)
	} catch (e) {
		throw wrapParseErrorStatic(e, clauseIndex, kind, text)
	}
}
function wrapParseErrorStatic(
	e: unknown,
	clauseIndex: number,
	kind: string,
	fragment: string
): never {
	const msg = (e as Error).message ?? String(e)
	throw new LqSyntaxError(
		clauseIndex,
		kind,
		fragment,
		`lq: clause ${clauseIndex} (${kind}) ${msg}: \`${fragment.trim()}\``
	)
}
function probeParse(fragment: string): void {
	const masked = fragment.replace(/\0(\d+)\0/g, (m) => '0'.repeat(m.length))
	parse(`(function(){ return (${masked}); })`, { ecmaVersion: 2020 })
}
export function validateStaticWriteTemplate(body: string, valuesLength: number): void {
	const parsed = parseLqBody(body, valuesLength)
	const mergedHead = mergeWriteSourceFrom(parsed.clauses[0].text.trim(), parsed.clauses.slice(1))
	const headForValidation = { ...parsed.clauses[0], text: mergedHead.headText }
	const spec = validateWriteHead(headForValidation, valuesLength)
	const scopeVars = new Set<string>()
	if (spec.rangeVar) scopeVars.add(spec.rangeVar)
	if (spec.sourceVar) {
		if (scopeVars.has(spec.sourceVar))
			fail(
				parsed.clauses[0].index,
				parsed.clauses[0].kind,
				parsed.clauses[0].text,
				`source variable '${spec.sourceVar}' shadows the target variable`
			)
		scopeVars.add(spec.sourceVar)
	}
	const shape = validateWriteClauses(
		spec.op,
		parsed.clauses[0].index,
		parsed.clauses[0].kind,
		parsed.clauses[0].text,
		parsed.clauses.slice(1 + mergedHead.consumed),
		scopeVars
	)
	if (spec.targetKey !== null && spec.sourceKey !== null) {
		for (const [frag, label] of [
			[spec.targetKey, 'on'],
			[spec.sourceKey, 'equals'],
		] as const) {
			checkIdents(frag, scopeVars, new Map(), new Set(), 1, label)
			try {
				probeParse(frag)
			} catch (e) {
				fail(1, label, frag, `expression does not parse (${(e as Error).message})`)
			}
		}
	}
	const lets = new Map<string, string>()
	for (const frag of shape.wheres) {
		checkIdents(frag, scopeVars, lets, new Set(), 1, 'where')
		try {
			probeParse(applyLets(frag, lets))
		} catch (e) {
			fail(1, 'where', frag, `expression does not parse (${(e as Error).message})`)
		}
	}
	if (shape.selectFrag) {
		checkIdents(shape.selectFrag, scopeVars, lets, new Set(), 1, 'select')
		const rawFrag = shape.selectFrag.trim()
		const isScalar =
			!rawFrag.startsWith('{') &&
			(spec.op === 'insert'
				? isScalarSelectable(shape.selectFrag, scopeVars)
				: isBareRangeRef(rawFrag, scopeVars))
		if (!rawFrag.startsWith('{') && !isScalar) {
			fail(
				1,
				'select',
				rawFrag,
				'the terminal `select` must be an object literal (`select { … }`) describing the record'
			)
		}
	}
	void spec
}
/**
 * Static probe mirroring `desugar`'s validation path without execution:
 * clause splits, identifier scope, and expression parse probes over
 * marker-masked text. Throws the same `LqSyntaxError` diagnostics; returns
 * silently when the template is language-valid (incl.
 * valid-but-uncompilable shapes). Never touches providers, never evaluates
 * placeholder values, never builds query plans.
 */
function desugarStaticProbe(body: string, valuesLength: number): void {
	const parsed = parseLqBody(body, valuesLength)
	const clauses = parsed.clauses
	const rangeVars = new Set<string>()
	const lets = new Map<string, string>()
	const letRenames = new Map<string, string>()
	let fromCount = 0
	let selectSeen = false
	let chainJoinCount = 0
	let joinPending = false
	let groupIntoKey: { elem: string; key: string; scopeVar: string } | null = null
	const pendingJoins: {
		rangeVar: string
		srcIdx: number | null
		intoVar: string | null
		outerVar: string
		outerKey: string
		innerKey: string
	}[] = []
	const scopeOf = (): string[] => [...rangeVars]
	for (const rawClause of clauses) {
		const { index, kind } = rawClause
		const letDef = kind === 'let' ? splitLetFragment(rawClause.text.trim()) : null
		const text =
			letDef === null
				? applyLetRenames(rawClause.text, letRenames)
				: `${letDef.name} = ${applyLetRenames(letDef.expr, letRenames)}`
		const frag = text.trim()
		if (kind === 'from') {
			fromCount++
			if (selectSeen) fail(index, kind, text, 'no clause may follow the terminal `select`')
			const dif = matchDefaultIfEmpty(frag)
			if (dif) {
				if (pendingJoins.length === 0)
					fail(
						index,
						kind,
						text,
						'`from ... in <g>.DefaultIfEmpty()` needs a preceding `join ... into <g>` for the same group'
					)
				const j = pendingJoins[pendingJoins.length - 1]
				if (dif.groupVar !== j.intoVar)
					fail(
						index,
						kind,
						text,
						`'${dif.groupVar}.DefaultIfEmpty()' does not match the pending \`join ... into ${j.intoVar}\``
					)
				if (fromCount > 2 || rangeVars.size > 1)
					fail(
						index,
						kind,
						text,
						'left-join `from` after `join...into` supports only a single base range variable'
					)
				noMarkers(dif.defaultText ?? '', index, kind)
				if (dif.defaultText) {
					checkIdents(
						applyLets(dif.defaultText, lets),
						rangeVars,
						lets,
						new Set([dif.rangeVar]),
						index,
						kind
					)
					try {
						probeParse(applyLets(dif.defaultText, lets))
					} catch (e) {
						fail(index, kind, text, `expression does not parse (${(e as Error).message})`)
					}
				}
				rangeVars.add(dif.rangeVar)
				continue
			}
			const parts = splitFromFragment(frag)
			if (!parts)
				fail(
					index,
					kind,
					text,
					'expected `from <var> in ${src}` (or `from <var> in <group>.DefaultIfEmpty()`)'
				)
			if (fromCount === 1) {
				const srcIdx = sourcePlaceholderIndex(parts.source)
				if (srcIdx === null)
					fail(index, kind, text, 'the first `from` source must be exactly one ${...} placeholder')
				if (srcIdx >= valuesLength)
					fail(
						index,
						kind,
						text,
						`placeholder \${${srcIdx}} is out of range (${valuesLength} value(s) supplied)`
					)
				rangeVars.add(parts.rangeVar)
			} else {
				const selParts = splitFromFragment(frag)
				if (!selParts) fail(index, kind, text, 'expected `from <var> in <outer>.<member>`')
				const srcIdx = sourcePlaceholderIndex(selParts.source)
				if (srcIdx !== null) fail(index, kind, text, 'only the first `from` takes a ${...} source')
				const mm = selParts.source
					.trim()
					.match(/^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)$/)
				if (!mm)
					fail(
						index,
						kind,
						text,
						'second `from` must be `from <v> in <outer>.<member>` (selectMany over a member)'
					)
				if (!rangeVars.has(mm[1])) fail(index, kind, text, `unknown range variable '${mm[1]}'`)
				if (selParts.rangeVar === mm[1] || rangeVars.has(selParts.rangeVar))
					fail(index, kind, text, `from variable '${selParts.rangeVar}' shadows a range variable`)
				if (lets.size > 0) fail(index, kind, text, '`let` before a second `from` is not supported')
				if (joinPending)
					fail(index, kind, text, '`from` after a non-terminal `join` is not supported')
				if (groupIntoKey !== null)
					fail(index, kind, text, '`from` after `group ... into` is not supported')
				rangeVars.add(selParts.rangeVar)
			}
			continue
		}
		if (kind === 'let') {
			if (selectSeen) fail(index, kind, text, 'no clause may follow the terminal `select`')
			const s = splitLetFragment(frag)
			if (!s) fail(index, kind, text, 'expected `let <name> = <expr>`')
			const stored = freshLetName(s.name, rangeVars, lets)
			noMarkers(s.expr, index, kind)
			const expandedRhs = expandLetsFixpoint(applyLets(s.expr, lets), lets)
			if (expandedRhs === null)
				fail(index, kind, text, `let name '${s.name}' has a cyclic definition`)
			checkIdents(expandedRhs as string, rangeVars, lets, new Set(), index, kind)
			try {
				probeParse(expandedRhs as string)
			} catch (e) {
				fail(index, kind, text, `expression does not parse (${(e as Error).message})`)
			}
			lets.set(stored, `(${expandedRhs as string})`)
			if (stored !== s.name) letRenames.set(s.name, stored)
			continue
		}
		if (kind === 'where') {
			if (selectSeen) fail(index, kind, text, 'no clause may follow the terminal `select`')
			if (/\bfrom\b/.test(maskStrings(frag)))
				fail(
					index,
					kind,
					text,
					'subqueries (`from … select` inside an expression) are not supported'
				)
			if (groupIntoKey !== null) {
				const expanded = applyLets(frag, lets)
				const alias = [...rangeVars][0] ?? groupIntoKey.scopeVar
				const maskedExpanded = expanded.replace(/\0(\d+)\0/g, (m) => '0'.repeat(m.length))
				const rewritten = rewriteGroupKeyRef(maskedExpanded, alias, groupIntoKey.key)
				if (rewritten === null) {
					const predicate = rewriteGroupFragment(maskedExpanded, alias)
					checkIdents(predicate, new Set(['key', 'entries']), new Map(), new Set(), index, kind)
					try {
						parseGroupPredicate(makeLambdaStatic(['key', 'entries'], predicate) as never)
					} catch (e) {
						throw wrapParseErrorStatic(e, index, kind, text)
					}
					continue
				}
				checkIdents(rewritten, new Set([groupIntoKey.scopeVar]), lets, new Set(), index, kind)
				try {
					probeParse(rewritten)
				} catch (e) {
					fail(index, kind, text, `expression does not parse (${(e as Error).message})`)
				}
				continue
			}
			checkIdents(applyLets(frag, lets), rangeVars, lets, new Set(), index, kind)
			try {
				probeParse(applyLets(frag, lets))
			} catch (e) {
				fail(index, kind, text, `expression does not parse (${(e as Error).message})`)
			}
			probePredicate(applyLets(frag, lets), rangeVars, index, kind, text)
			continue
		}
		if (kind === 'orderby') {
			if (selectSeen) fail(index, kind, text, 'no clause may follow the terminal `select`')
			if (groupIntoKey !== null)
				fail(
					index,
					kind,
					text,
					'`orderby` after `group ... into` is not supported — order before the `into`, or project with `select` then order'
				)
			if (joinPending)
				fail(
					index,
					kind,
					text,
					'`orderby` between `join` and its `select` is not supported — project with `select` first'
				)
			const keys = splitOrderbyKeys(frag)
			if (keys.length === 0 || keys.some((k) => !k.key))
				fail(index, kind, text, 'expected `orderby <key> [ascending|descending] (, ...)`')
			for (const k of keys) {
				checkIdents(applyLets(k.key, lets), rangeVars, lets, new Set(), index, kind)
				try {
					probeParse(applyLets(k.key, lets))
				} catch (e) {
					fail(index, kind, text, `expression does not parse (${(e as Error).message})`)
				}
			}
			continue
		}
		if (kind === 'join') {
			if (selectSeen) fail(index, kind, text, 'no clause may follow the terminal `select`')
			chainJoinCount++
			if (chainJoinCount > 1) fail(index, kind, text, 'chained `join` is not supported')
			if (joinPending)
				fail(index, kind, text, 'chained `join` before the pending `join` selects is not supported')
			if (groupIntoKey !== null)
				fail(index, kind, text, '`join` after `group ... into` is not supported')
			const s = splitJoinFragment(frag)
			if (!s)
				fail(index, kind, text, 'expected `join <v> in ${src} on <ok> equals <ik> [into <g>]`')
			const srcIdx = sourcePlaceholderIndex(s.srcText)
			if (srcIdx === null)
				fail(index, kind, text, 'the `join` source must be exactly one ${...} placeholder')
			if (srcIdx >= valuesLength)
				fail(index, kind, text, `placeholder \${${srcIdx}} is out of range`)
			if (isSelectManyTarget(s.srcText))
				fail(index, kind, text, 'join source must be a placeholder, not a member path')
			checkIdents(applyLets(s.outerKey, lets), rangeVars, lets, new Set(), index, kind)
			checkIdents(
				applyLets(s.innerKey, lets),
				new Set([...scopeOf(), s.rangeVar]),
				lets,
				new Set(),
				index,
				kind
			)
			try {
				probeParse(s.outerKey)
				probeParse(s.innerKey)
			} catch (e) {
				fail(index, kind, text, `expression does not parse (${(e as Error).message})`)
			}
			if (s.intoVar) {
				if ([...rangeVars].some((v) => v === s.intoVar))
					fail(index, kind, text, `join group name '${s.intoVar}' shadows a range variable`)
				pendingJoins.push({
					rangeVar: s.rangeVar,
					srcIdx,
					intoVar: s.intoVar,
					outerVar: [...rangeVars][0],
					outerKey: s.outerKey,
					innerKey: s.innerKey,
				})
			} else {
				rangeVars.add(s.rangeVar)
				joinPending = true
			}
			continue
		}
		if (kind === 'group') {
			if (selectSeen) fail(index, kind, text, '`select` before `group` is not supported')
			if (joinPending)
				fail(index, kind, text, '`group` after a non-terminal `join` is not supported')
			const s = splitGroupFragment(frag)
			if (!s) fail(index, kind, text, 'expected `group <elem> by <key> [into <g>]`')
			if (/\bfrom\b/.test(maskStrings(s.element)) || /\bfrom\b/.test(maskStrings(s.key)))
				fail(index, kind, text, 'subqueries are not supported')
			checkIdents(applyLets(s.element, lets), rangeVars, lets, new Set(), index, kind)
			checkIdents(applyLets(s.key, lets), rangeVars, lets, new Set(), index, kind)
			try {
				probeParse(s.element)
				probeParse(s.key)
			} catch (e) {
				fail(index, kind, text, `expression does not parse (${(e as Error).message})`)
			}
			if (s.intoVar) {
				const preScope = [...rangeVars][0] ?? s.intoVar
				rangeVars.clear()
				rangeVars.add(s.intoVar)
				groupIntoKey = { elem: s.element, key: s.key, scopeVar: preScope }
			} else selectSeen = true
			continue
		}
		if (kind === 'select') {
			const intoSplit = splitTopLevelIntoSelect(frag)
			if (intoSplit) {
				selectSeen = false
				if (/\bfrom\b/.test(maskStrings(intoSplit[0])))
					fail(index, kind, text, 'subqueries are not supported')
				const normalizedExpr = normalizeSelectFragment(
					intoSplit[0].trim(),
					visibleSelectVars(
						rangeVars,
						pendingJoins.map((j) => ({ outerVar: j.outerVar, intoVar: j.intoVar }))
					),
					index,
					kind,
					text
				)
				assertNoDuplicateOutputKeys(normalizedExpr, index, kind, text)
				if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(intoSplit[1].trim()))
					fail(index, kind, text, 'expected `select <expr> into <g>`')
				checkIdents(applyLets(normalizedExpr, lets), rangeVars, lets, new Set(), index, kind)
				rangeVars.clear()
				rangeVars.add(intoSplit[1].trim())
			} else {
				if (selectSeen) fail(index, kind, text, 'only one terminal `select` is allowed')
				selectSeen = true
				if (joinPending) joinPending = false
				const normalized = normalizeSelectFragment(
					frag,
					visibleSelectVars(
						rangeVars,
						pendingJoins.map((j) => ({ outerVar: j.outerVar, intoVar: j.intoVar }))
					),
					index,
					kind,
					text
				)
				assertNoDuplicateOutputKeys(normalized, index, kind, text)
				checkIdents(
					applyLets(normalized, lets),
					visibleSelectVars(
						rangeVars,
						pendingJoins.map((j) => ({ outerVar: j.outerVar, intoVar: j.intoVar }))
					),
					lets,
					new Set(),
					index,
					kind
				)
				try {
					probeParse(applyLets(normalized, lets))
				} catch (e) {
					fail(index, kind, text, `expression does not parse (${(e as Error).message})`)
				}
			}
			continue
		}
		fail(index, kind, text, `unsupported clause`)
	}
	if (!clauses.some((c) => c.kind === 'select'))
		fail(
			clauses[clauses.length - 1].index,
			clauses[clauses.length - 1].kind,
			clauses[clauses.length - 1].text,
			'a query must end with `select`'
		)
}
