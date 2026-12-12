/**
 * Shared editor scope + type analysis for diagnostics, hover, and completion.
 *
 * `analyzeTemplate` extracts one per-template view reused by all three
 * features: template/interpolation spans, original clause spans, visible
 * bindings, and lazily-resolved row/member types. Diagnostics keep
 * runtime-identical message strings; hover/completion read the same
 * bindings. Single-`from` reads report unknown members (`u.nam` reusing the
 * runtime `checkIdents` shape verbatim so Problems-panel text matches the
 * runtime tag) and comparison mismatches (`u.age != 'Finance'` naming both
 * types). Placeholders in value position are opaque spans -- never checked,
 * never interpolated. Unsupported scopes (join/group/continuation reads,
 * deeper member chains, unresolvable sources) skip without invented types.
 */

import {
	type ClauseSpan,
	expandReceiverBody,
	type FragmentTokenSpan,
	locateReceiverField,
	locateTokenInFragment,
	mapMarkedToSource,
	markedRangeForError,
	markSourcePlaceholders,
	matchReceiverProjection,
	mergeInsertSourceFrom,
	mergeWriteSourceFrom,
	parseLqBody,
	sourcePlaceholderIndex,
	splitInsertHeadFragment,
	splitTopLevelEntries,
	splitUpdateDeleteHeadFragment,
} from '@linq.ts/lq/plugin'
import { parse } from 'acorn'
import { OPAQUE_PLACEHOLDER, structuredDiagnostics } from './analysis/diagnostics'
import { enrichScopeGraph } from './analysis/enrich'
import { analyzeQuery } from './analysis/index'
import { buildScopeGraph } from './analysis/scopes'
import type { LqTypeHandle } from './analysis/types'
import { collectionType, objectTypeHandles, scalarType } from './analysis/types'

export interface LqTypeDiagnostic {
	/** Original-body (source-level `${...}`) offsets. */
	start: number
	end: number
	message: string
	/** 1-based clause index the diagnostic belongs to. */
	clauseIndex: number
	/** Clause kind (`where`, `select`, `on`, ...). */
	kind: string
}

/** One template's shared editor analysis. */
export interface LqTemplateAnalysis {
	/** Supported scope kind: single-source read or write op. */
	kind: 'read' | 'update' | 'delete' | 'insert'
	/** Range variables visible in checked fragments (clause visibility). */
	visibleVars: string[]
	/** Original-body spans of each checked clause (for hover/completion). */
	clauses: {
		index: number
		kind: string
		span: ClauseSpan
		fragmentStart: number
		fragmentEnd: number
	}[]
	/** Original-body spans of each `${...}` interpolation (excluded zones). */
	interpolations: { start: number; end: number }[]
	/** Bind each visible variable to its row/member type, lazily. */
	resolveVar: (name: string) => { props: ElementProps; typeString: string } | null
	/** Marked-body text (NUL sentinels), the coordinate system checkers use. */
	marked: string
	/** Original source-level body (`${...}` intact). */
	body: string
}

/** Variable binding for one write-template scope slot. */
export interface WriteScopeVar {
	/** Range variable name (`update`/`delete` target or insert-source variable). */
	name: string
	/** Placeholder index of the expression to resolve (`target` or insertion `source`). */
	placeholderIndex: number
	/** Role: the writable target or the readable insertion source. */
	role: 'target' | 'source'
}

export interface WriteTemplateScope {
	op: 'update' | 'delete' | 'insert'
	vars: WriteScopeVar[]
	fragments: Fragment[]
}

/**
 * Structural gate for write templates: bind the update/delete target
 * variable and the insert-source variable (when present) to their
 * placeholder indexes, and collect `where`/`select` fragments for
 * scope/type checking. Returns null for non-write templates or shapes
 * the scope checker does not cover (unsupported clauses stay with the
 * syntax validator, which reports the clause-index diagnostic).
 */
export function analyzeWriteTemplate(body: string): WriteTemplateScope | null {
	let marked: string
	let count: number
	try {
		;({ marked, count } = markSourcePlaceholders(body))
	} catch {
		return null
	}
	let parsed: { clauses: Array<{ index: number; kind: string; text: string }> }
	try {
		parsed = parseLqBody(marked, count)
	} catch {
		return null
	}
	if (parsed.clauses.length === 0) return null
	const head = parsed.clauses[0]
	if (head.kind !== 'update' && head.kind !== 'delete' && head.kind !== 'insert') return null
	const vars: WriteScopeVar[] = []
	if (head.kind === 'update' || head.kind === 'delete') {
		// Single-target AND source-driven heads (`… from s in ${src} on …`)
		// merge like the runtime before splitting (see
		// `mergeWriteSourceFrom` + `splitUpdateDeleteHeadFragment`).
		const merged = mergeWriteSourceFrom(
			head.text.trim(),
			parsed.clauses.slice(1).map((c) => ({ index: c.index, kind: c.kind, text: c.text }))
		)
		const parts = splitUpdateDeleteHeadFragment(merged.headText)
		if (!parts) return null
		const idx = sourcePlaceholderIndex(parts.target)
		if (idx === null) return null
		vars.push({ name: parts.rangeVar, placeholderIndex: idx, role: 'target' })
		if (parts.sourceVar !== null && parts.source !== null) {
			const sIdx = sourcePlaceholderIndex(parts.source)
			if (sIdx === null) return null
			vars.push({ name: parts.sourceVar, placeholderIndex: sIdx, role: 'source' })
			// Join keys ride the scope too: `checkWriteTemplate` reports
			// unknown range vars inside `on`/`equals` verbatim (clause 1).
			if (parts.targetKey !== null && parts.sourceKey !== null) {
				vars.push({ name: `on:${parts.targetKey}`, placeholderIndex: -1, role: 'target' })
				vars.push({ name: `equals:${parts.sourceKey}`, placeholderIndex: -2, role: 'source' })
			}
		}
		// The merged `from` is the head continuation, not a scope fragment.
		const fragments: Fragment[] = []
		for (const c of parsed.clauses.slice(1 + merged.consumed)) {
			if (c.kind !== 'where' && c.kind !== 'select') {
				if (c.kind !== head.kind) return null
				continue
			}
			fragments.push({ index: c.index, kind: c.kind, text: c.text })
		}
		return { op: head.kind as 'update' | 'delete', vars, fragments }
	} else {
		// Source-driven insert lexes `insert … from s in ${src}` as an
		// `insert` head plus a `from` clause — merge them like the runtime
		// (see `mergeInsertSourceFrom`) before splitting the head.
		const merged = mergeInsertSourceFrom(
			head.text.trim(),
			parsed.clauses.slice(1).map((c) => ({ index: c.index, kind: c.kind, text: c.text }))
		)
		const parts = splitInsertHeadFragment(merged.headText)
		if (!parts) return null
		// Target-only insert: no bindable range variable; source-driven
		// insert binds the source variable for `where`/`select` checking.
		if (parts.sourceVar !== null && parts.source !== null) {
			const idx = sourcePlaceholderIndex(parts.source)
			if (idx === null) return null
			vars.push({ name: parts.sourceVar, placeholderIndex: idx, role: 'source' })
		}
		// The merged `from` is the head continuation, not a scope fragment.
		const fragments: Fragment[] = []
		for (const c of parsed.clauses.slice(1 + merged.consumed)) {
			if (c.kind !== 'where' && c.kind !== 'select') {
				if (c.kind !== head.kind) return null
				continue
			}
			fragments.push({ index: c.index, kind: c.kind, text: c.text })
		}
		return { op: head.kind as 'insert', vars, fragments }
	}
}

/** Element-type view: member name -> TS type string (`number`, `string`, ...). */
export type ElementProps = ReadonlyMap<string, string>

/**
 * Check a write template against per-placeholder element types: bind the
 * target variable (update/delete) or insertion-source variable
 * (source-driven insert) and reuse the same unknown-member / type-mismatch
 * diagnostics as read templates. Target-only inserts carry no range
 * variable and always yield no diagnostics here — syntax validation owns
 * them. Returns null when a variable's type is unresolvable (skip, so
 * diagnostics degrade to the syntax-only path).
 */

/** Resolve the `${i}` placeholder to its element's members, or null to skip. */
export type ElementResolver = (placeholderIndex: number) => ElementProps | null

interface Fragment {
	index: number
	kind: string
	text: string
}

/** Structural gate: single-`from`, no join/group/second-from/let subqueries. */
export function analyzeSingleFrom(body: string): {
	rangeVar: string
	sourceIndex: number
	fragments: Fragment[]
} | null {
	let marked: string
	let count: number
	try {
		;({ marked, count } = markSourcePlaceholders(body))
	} catch {
		return null
	}
	void count
	let parsed: { clauses: Array<{ index: number; kind: string; text: string }> }
	try {
		parsed = parseLqBody(marked, 0)
	} catch {
		return null
	}
	if (parsed.clauses.length === 0 || parsed.clauses[0].kind !== 'from') return null
	// Single-source scope: exactly one `from`, no join/group/second-from.
	const froms = parsed.clauses.filter((c) => c.kind === 'from')
	if (froms.length !== 1) return null
	if (parsed.clauses.some((c) => c.kind === 'join' || c.kind === 'group')) return null
	const NUL = String.fromCharCode(0)
	const fromText = froms[0].text.replace(new RegExp(`${NUL}(\\d+)${NUL}`, 'g'), '${$1}')
	const m = fromText.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s+in\s+(.+)$/s)
	if (!m) return null
	const srcIdx = sourcePlaceholderIndex(m[2].trim().replace(/\$\{(\d+)\}/g, `${NUL}$1${NUL}`))
	if (srcIdx === null) return null
	return {
		rangeVar: m[1],
		sourceIndex: srcIdx,
		fragments: parsed.clauses
			.filter((c) => c.kind === 'where' || c.kind === 'orderby' || c.kind === 'select')
			.map((c) => ({ index: c.index, kind: c.kind, text: c.text })),
	}
}

/** Expand a receiver-shorthand select when the receiver is the range var. */
function expandReceiverSelect(fragment: string, rangeVar: string): string {
	try {
		const m = matchReceiverProjection(fragment)
		if (!m || m.receiver !== rangeVar) return fragment
		return expandReceiverBody(m.receiver, m.body)
	} catch {
		return fragment
	}
}

/** `u` in `u.nam`, or null for `Math.floor` / globals. */
function memberBase(member: { object?: unknown }): string | null {
	const obj = member.object as { type?: string; name?: string } | undefined
	return obj?.type === 'Identifier' ? (obj.name ?? null) : null
}

function memberProp(member: { property?: unknown; computed?: boolean }): string | null {
	if (member.computed === true) return null
	const prop = member.property as { type?: string; name?: string } | undefined
	return prop?.type === 'Identifier' ? (prop.name ?? null) : null
}

/** Minimal binary-expression view for comparison span recovery. */
interface BinaryNode {
	left?: { start?: number; end?: number }
	right?: { start?: number; end?: number }
}

/** Fragment-relative span covering a comparison (`left op right`). */
function comparisonSpan(fragment: string, node: BinaryNode): { start: number; end: number } | null {
	const s = node.left?.start
	const e = node.right?.end
	if (typeof s !== 'number' || typeof e !== 'number') return null
	// Acorn parses `(lowered)` with a 1-char `(` wrapper offset.
	const start = s - 1
	const end = e - 1
	if (start < 0 || end <= start || end > fragment.length) return null
	return { start, end }
}

/**
 * Walk an acorn fragment AST collecting (a) unknown member accesses on the
 * range var and (b) comparison mismatches (member type vs literal side).
 */
function checkFragment(
	fragment: string,
	rangeVar: string,
	elementProps: ElementProps,
	clauseIndex: number,
	kind: string
): {
	message: string
	span: FragmentTokenSpan | null
	comparison: { start: number; end: number } | null
}[] {
	const errors: {
		message: string
		span: FragmentTokenSpan | null
		comparison: { start: number; end: number } | null
	}[] = []
	// Value-position placeholders lower to the opaque identifier (opaque +
	// skipped): keeps the comparison parseable without inferring `number`.
	const NUL = String.fromCharCode(0)
	// Receiver shorthand (`u.{ id, ... }`) is not a JS expression: expand it
	// to the ordinary object form first so unknown members (`u.nam`) report
	// exactly as they do for `select { nam: u.nam }`. Malformed bodies stay
	// unexpanded and fail the parse below silently, as before.
	const selectFrag = expandReceiverSelect(fragment, rangeVar)
	const lowered = selectFrag.replace(new RegExp(`${NUL}\\d+${NUL}`, 'g'), OPAQUE_PLACEHOLDER)
	let ast: unknown
	try {
		ast = parse(`(${lowered})`, { ecmaVersion: 2020 })
	} catch {
		return errors
	}
	const JS_GLOBALS = new Set([
		'Math',
		'Number',
		'String',
		'Boolean',
		'Date',
		'JSON',
		'Object',
		'Array',
	])
	const failUnknown = (name: string): string =>
		`lq: clause ${clauseIndex} (${kind}) unknown range variable '${name}' (visible: ${rangeVar}) \u2014 check the spelling (join/group/let/second-from/into introduce new range variables): \`${fragment.trim()}\``
	const literalKind = (node: { type?: string; name?: string; value?: unknown }): string | null => {
		// Opaque placeholders are not literals: skip them so they stay silent.
		if (node?.type === 'Identifier' && node.name === OPAQUE_PLACEHOLDER) return null
		if (node?.type !== 'Literal') return null
		const v = (node as { value?: unknown }).value
		if (typeof v === 'string') return 'string'
		if (typeof v === 'number') return 'number'
		if (typeof v === 'boolean') return 'boolean'
		if (v === null) return 'null'
		return null
	}
	const memberType = (node: unknown): string | null => {
		const n = node as {
			type?: string
			name?: string
			object?: unknown
			property?: unknown
			computed?: boolean
		}
		// Opaque placeholders never contribute a member type.
		if (n?.type === 'Identifier' && n.name === OPAQUE_PLACEHOLDER) return null
		if (n?.type !== 'MemberExpression' || n.computed === true) return null
		if (memberBase({ object: n.object }) !== rangeVar) return null
		const prop = memberProp({ property: n.property, computed: n.computed })
		if (prop === null) return null
		return elementProps.get(prop) ?? null
	}
	const walk = (node: unknown, parent: unknown): void => {
		if (node === null || typeof node !== 'object') return
		const n = node as Record<string, unknown> & {
			type?: string
			operator?: string
			left?: unknown
			right?: unknown
		}
		if (n.type === 'MemberExpression' && (n as { computed?: boolean }).computed !== true) {
			const base = memberBase({ object: n.object as { object?: unknown } as never })
			const p = parent as { type?: string } | null
			const isCalleeProp = p?.type === 'CallExpression'
			if (base === rangeVar && !isCalleeProp) {
				const prop = memberProp({
					property: n.property,
					computed: (n as { computed?: boolean }).computed,
				})
				if (prop !== null && !elementProps.has(prop) && !JS_GLOBALS.has(prop)) {
					const tok = `${rangeVar}.${prop}`
					errors.push({
						message: failUnknown(tok),
						span: locateTokenInFragment(fragment, tok, 0),
						comparison: null,
					})
				}
			}
		}
		if (
			n.type === 'BinaryExpression' &&
			typeof n.operator === 'string' &&
			['!=', '==', '===', '!==', '<', '>', '<=', '>='].includes(n.operator)
		) {
			const lt = memberType(n.left)
			const rt = memberType(n.right)
			const ll = literalKind(n.left as { type?: string; value?: unknown })
			const rl = literalKind(n.right as { type?: string; value?: unknown })
			const pair: [string | null, string | null] | null =
				lt !== null && rl !== null ? [lt, rl] : rt !== null && ll !== null ? [rt, ll] : null
			if (pair !== null && pair[0] !== pair[1] && pair[0] !== 'null' && pair[1] !== 'null') {
				const msg = `lq: clause ${clauseIndex} (${kind}) type mismatch: ${pair[0]} vs ${pair[1]}: \`${fragment.trim()}\``
				errors.push({
					message: msg,
					span: null,
					comparison: comparisonSpan(fragment, n as unknown as BinaryNode),
				})
			}
		}
		for (const v of Object.values(n)) {
			if (Array.isArray(v)) {
				for (const x of v) walk(x, node)
			} else if (v !== null && typeof v === 'object') walk(v, node)
		}
	}
	walk(ast, null)
	return errors
}

/**
 * Pair-aware fragment check: both range vars stay visible (source-driven
 * update/delete `where`/patch), unknown member access reports against the
 * pair. Single-var callers keep `checkFragment`; this is the two-var form.
 */
function checkFragmentPair(
	fragment: string,
	bound: ReadonlyMap<string, ElementProps>,
	clauseIndex: number,
	kind: string
): {
	message: string
	span: FragmentTokenSpan | null
	comparison: { start: number; end: number } | null
}[] {
	const visible = [...bound.keys()]
	if (visible.length <= 1) {
		const sole = visible[0]
		if (!sole) return []
		return checkFragment(fragment, sole, bound.get(sole) as ElementProps, clauseIndex, kind)
	}
	const errors: {
		message: string
		span: FragmentTokenSpan | null
		comparison: { start: number; end: number } | null
	}[] = []
	const NUL = String.fromCharCode(0)
	const lowered = fragment.replace(new RegExp(`${NUL}\\d+${NUL}`, 'g'), OPAQUE_PLACEHOLDER)
	let ast: unknown
	try {
		ast = parse(`(${lowered})`, { ecmaVersion: 2020 })
	} catch {
		return errors
	}
	const JS_GLOBALS = new Set([
		'Math',
		'Number',
		'String',
		'Boolean',
		'Date',
		'JSON',
		'Object',
		'Array',
	])
	const failUnknown = (name: string): string =>
		`lq: clause ${clauseIndex} (${kind}) unknown range variable '${name}' (visible: ${visible.join(', ')}) — check the spelling (join/group/let/second-from/into introduce new range variables): \`${fragment.trim()}\``
	const walk = (node: unknown, parent: unknown): void => {
		if (node === null || typeof node !== 'object') return
		const n = node as Record<string, unknown> & { type?: string }
		if (n.type === 'MemberExpression' && (n as { computed?: boolean }).computed !== true) {
			const base = memberBase({ object: n.object as { object?: unknown } as never })
			const p = parent as { type?: string } | null
			const isCalleeProp = p?.type === 'CallExpression'
			if (base !== null && !isCalleeProp && !visible.includes(base) && !JS_GLOBALS.has(base)) {
				// Bare globals (`Math`) are fine; anything else with no visible
				// binding is an unknown range variable.
				const prop = memberProp({
					property: (n as { property?: unknown }).property,
					computed: (n as { computed?: boolean }).computed,
				})
				errors.push({
					message: failUnknown(prop !== null ? `${base}.${prop}` : base),
					span:
						prop !== null
							? locateTokenInFragment(fragment, `${base}.${prop}`, 0)
							: locateTokenInFragment(fragment, base, 0),
					comparison: null,
				})
			} else if (base !== null && visible.includes(base)) {
				const props = bound.get(base)
				const prop = memberProp({
					property: (n as { property?: unknown }).property,
					computed: (n as { computed?: boolean }).computed,
				})
				if (prop !== null && props && !props.has(prop) && !JS_GLOBALS.has(prop)) {
					errors.push({
						message: failUnknown(`${base}.${prop}`),
						span: locateTokenInFragment(fragment, `${base}.${prop}`, 0),
						comparison: null,
					})
				}
			}
		}
		if (n.type === 'Identifier') {
			const name = (n as { name?: unknown }).name
			if (
				typeof name === 'string' &&
				// The opaque placeholder is not a user identifier: never report it.
				name !== OPAQUE_PLACEHOLDER &&
				!visible.includes(name) &&
				!JS_GLOBALS.has(name) &&
				!(name in Math) &&
				!['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'].includes(name)
			) {
				const p = parent as {
					type?: string
					property?: unknown
					computed?: boolean
					key?: unknown
				} | null
				const isMemberProp =
					p?.type === 'MemberExpression' && (p.property as unknown) === node && p.computed !== true
				const isObjKey =
					p?.type === 'Property' && (p.key as unknown) === node && p.computed !== true
				if (!isMemberProp && !isObjKey)
					errors.push({
						message: failUnknown(name),
						span: locateTokenInFragment(fragment, name, 0),
						comparison: null,
					})
			}
		}
		for (const v of Object.values(n)) {
			if (Array.isArray(v)) {
				for (const x of v) walk(x, node)
			} else if (v !== null && typeof v === 'object') walk(v, node)
		}
	}
	walk(ast, null)
	return errors
}

/** Check a write template against per-placeholder element types. */
export function checkWriteTemplate(
	body: string,
	resolve: ElementResolver
): LqTypeDiagnostic[] | null {
	const scope = analyzeWriteTemplate(body)
	if (!scope) return null
	// Bind each scope variable to its element type; an unresolvable slot
	// degrades to the syntax-only path (shared with read templates). Join-key
	// pseudo-vars (`on:…`/`equals:…`) carry no type — they only surface
	// verbatim key-scope diagnostics below.
	const bound = new Map<string, ElementProps>()
	for (const v of scope.vars) {
		if (v.name.startsWith('on:') || v.name.startsWith('equals:')) continue
		if (v.placeholderIndex < 0) continue
		const props = resolve(v.placeholderIndex)
		if (!props) return null
		bound.set(v.name, props)
	}
	if (bound.size === 0) return []
	const out: LqTypeDiagnostic[] = []
	const map = mapMarkedToSource(body)
	let parsed: {
		clauses: {
			index: number
			kind: string
			text: string
			span?: ClauseSpan
			fragmentStart?: number
			fragmentEnd?: number
		}[]
	} | null = null
	try {
		parsed = parseLqBody(
			map.marked,
			scope.vars.reduce((m, v) => Math.max(m, v.placeholderIndex), 0) + 1
		)
	} catch {
		parsed = null
	}
	const pushRanged = (
		clauseIndex: number,
		kind: string,
		message: string,
		span: FragmentTokenSpan | null,
		comparison: { start: number; end: number } | null,
		fragment: string
	): void => {
		const loc = locateRanged(map, parsed, clauseIndex, kind, message, span, comparison, fragment)
		out.push({ start: loc.start, end: loc.end, message, clauseIndex, kind })
	}
	// Join keys check FIRST (clause 1, both range vars visible): an unknown
	// range var in either key names the variable plus the visible pair —
	// verbatim with the runtime `validateWriteTemplate` shape.
	for (const v of scope.vars) {
		const sep = v.name.indexOf(':')
		if (sep === -1) continue
		const kind = v.name.slice(0, sep)
		if (kind !== 'on' && kind !== 'equals') continue
		const frag = v.name.slice(sep + 1)
		for (const d of checkFragmentPair(frag, bound, 1, kind)) {
			pushRanged(1, kind, d.message, d.span, d.comparison, frag)
		}
	}
	for (const f of scope.fragments) {
		// Single-target fragments have exactly one scope variable; check
		// against it. Source-driven fragments check pair-aware: fragment
		// text validates with both range vars visible (BOTH stay in scope
		// for `where` and for the update patch).
		if (bound.size === 1) {
			const sole = [...bound.keys()][0]
			const props = bound.get(sole)
			if (!props) continue
			for (const d of checkFragment(f.text, sole, props, f.index, f.kind)) {
				pushRanged(f.index, f.kind, d.message, d.span, d.comparison, f.text)
			}
		} else {
			for (const d of checkFragmentPair(f.text, bound, f.index, f.kind)) {
				pushRanged(f.index, f.kind, d.message, d.span, d.comparison, f.text)
			}
		}
		// Selected property check: pair-aware. Terminal `select` on a
		// source-driven update projects the PATCH shape (target type); on a
		// source-driven insert it projects the RECORD shape (source type).
		// Single-target checks keep exact prior behavior.
		const boundProps: ReadonlyMap<string, string> | null = (() => {
			if (bound.size === 1) return bound.get([...bound.keys()][0]) ?? null
			// update/delete patch: target shape (scope.vars[0] is the target
			// slot; checkWriteTemplate bound it above).
			if ((scope.op === 'update' || scope.op === 'delete') && scope.vars.length >= 2) {
				return bound.get(scope.vars[0].name) ?? null
			}
			// insert record: source shape (sole bound entry when present).
			if (scope.op === 'insert' && bound.size >= 1) return bound.get([...bound.keys()][0]) ?? null
			return null
		})()
		const known = boundProps ? [...boundProps.keys()] : null
		// Selected property check: when the target/source TYPE IS KNOWN,
		// unknown output keys in the terminal object selection diagnose
		// (shared clause-index message shape). Dynamic shapes stay silent —
		// runtime source validation is authoritative for those.
		if (f.kind === 'select' && f.text.trim().startsWith('{')) {
			if (boundProps === null || known === null) continue
			for (const key of selectOutputKeys(f.text)) {
				if (!(boundProps as ReadonlyMap<string, string>).has(key)) {
					const selMsg =
						`lq: clause ${f.index} (${f.kind}) unknown selected property '${key}' ` +
						`(known: ${(known as string[]).join(', ') || '(none)'}) — check the target type: ` +
						`\`${f.text.trim()}\``
					pushRanged(f.index, f.kind, selMsg, locateTokenInFragment(f.text, key, 0), null, f.text)
				}
			}
		}
	}
	return out
}

/** Output keys contributed by a top-level object selection (best effort). */
function selectOutputKeys(fragment: string): string[] {
	const t = fragment.trim()
	if (!t.startsWith('{') || !t.endsWith('}')) return []
	const out: string[] = []
	for (const entry of splitTopLevelEntries(t.slice(1, -1))) {
		const colon = entry.indexOf(':')
		const rawKey = (colon === -1 ? entry : entry.slice(0, colon)).trim()
		if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawKey)) out.push(rawKey)
	}
	return out
}

/** Rich structured resolver: placeholder index to host-neutral handle. */
export type RichTypeResolver = (placeholderIndex: number) => LqTypeHandle | null

export function checkSingleFromTemplate(
	body: string,
	resolve: ElementResolver,
	rich?: RichTypeResolver
): LqTypeDiagnostic[] {
	// Structured-first for reads (design 3.1): the shared scope/type
	// analysis is the single source for read feedback. Legacy flat analysis
	// SHALL NOT run first — a non-null legacy result can be incomplete while
	// appearing authoritative. Write templates keep the legacy write path
	// (scope graphs are read-only in this change).
	const useRich = rich ?? handlesForResolver(resolve)
	let graph: ReturnType<typeof buildScopeGraph> = null
	try {
		graph = buildScopeGraph(body, useRich)
	} catch {
		graph = null
	}
	// Enrich inferred bindings (let aliases, projections, grouping
	// keys/elements) BEFORE diagnostics so member checking sees inferred
	// types. Enrichment never blocks: failures keep the raw graph.
	if (graph) {
		try {
			enrichScopeGraph(graph)
		} catch {
			/* raw graph stands */
		}
	}
	if (!graph) {
		// Legacy contract: unknown-source and out-of-scope shapes return []
		// (not null) from the read path; write templates never reach here.
		try {
			const plan = analyzeSingleFrom(body)
			if (!plan) return []
			const props = resolve(plan.sourceIndex)
			if (!props) return []
			return checkSingleFromInner(body, plan, props)
		} catch {
			return []
		}
	}
	// Unresolvable first source (no known binding) degrades to syntax-only,
	// preserving the legacy unknown-source contract.
	if (graph.bindings.length > 0 && graph.bindings.every((b) => b.type.isUnknown())) return []
	// Flat display-string fixtures only model single-from reads with scalar
	// displays: multi-clause queries against them cannot resolve member paths
	// (all unknown). Fall back to the legacy single-source check for that
	// plan, else stay silent (preserves the old out-of-scope gate).
	const kinds = graph.clauses.map((c) => c.kind)
	const multi =
		kinds.filter((k) => k === 'from').length > 1 ||
		kinds.includes('join') ||
		kinds.includes('group')
	if (multi && !rich) {
		const plan = analyzeSingleFrom(body)
		if (!plan) return []
		const props = resolve(plan.sourceIndex)
		if (!props) return []
		return checkSingleFromInner(body, plan, props)
	}
	return structuredDiagnostics(body, graph).map((d) => ({
		start: d.start,
		end: d.end,
		message: d.message,
		clauseIndex: d.clauseIndex,
		kind: d.kind,
	}))
}

function handlesForResolver(resolve: ElementResolver): (i: number) => LqTypeHandle | null {
	return (i: number) => {
		const m = resolve(i)
		if (!m) return null
		// Display strings are display-only: scalar leaves only — never parse
		// them to recover nested structure. Nested paths through these
		// properties resolve to unknown (never reported as missing).
		const entries = new Map<string, { type: LqTypeHandle }>()
		for (const [k, v] of m) entries.set(k, { type: scalarType(v) })
		return collectionType(objectTypeHandles(entries))
	}
}

function checkSingleFromInner(
	body: string,
	plan: { rangeVar: string; sourceIndex: number; fragments: Fragment[] },
	props: ElementProps
): LqTypeDiagnostic[] {
	const out: LqTypeDiagnostic[] = []
	const map = mapMarkedToSource(body)
	let parsed: {
		clauses: {
			index: number
			kind: string
			text: string
			span?: ClauseSpan
			fragmentStart?: number
			fragmentEnd?: number
		}[]
	} | null = null
	try {
		parsed = parseLqBody(map.marked, plan.sourceIndex + 1)
	} catch {
		parsed = null
	}
	for (const f of plan.fragments) {
		for (const d of checkFragment(f.text, plan.rangeVar, props, f.index, f.kind)) {
			const loc = locateRanged(
				map,
				parsed,
				f.index,
				f.kind,
				d.message,
				d.span,
				d.comparison,
				f.text
			)
			out.push({
				start: loc.start,
				end: loc.end,
				message: d.message,
				clauseIndex: f.index,
				kind: f.kind,
			})
		}
	}
	return out
}

/** Map a fragment-relative token/comparison span to original-body offsets. */
function locateRanged(
	map: ReturnType<typeof mapMarkedToSource>,
	parsed: {
		clauses: {
			index: number
			kind: string
			text: string
			span?: ClauseSpan
			fragmentStart?: number
			fragmentEnd?: number
		}[]
	} | null,
	clauseIndex: number,
	kind: string,
	message: string,
	span: FragmentTokenSpan | null,
	comparison: { start: number; end: number } | null,
	fragment: string
): { start: number; end: number } {
	if (parsed) {
		const clause =
			parsed.clauses.find((c) => c.index === clauseIndex) ??
			parsed.clauses.find((c) => c.kind === kind)
		if (clause) {
			const fragStart = clause.fragmentStart ?? clause.span?.start ?? 0
			const pick = comparison ?? span
			// Receiver shorthand: unknown bare fields resolve in the ORIGINAL
			// `u.{ ... }` body, not the expanded object text.
			const quoted = message.match(/'([^']+)'/)?.[1]
			if (quoted) {
				const recvField = quoted.includes('.') ? (quoted.split('.').pop() ?? '') : quoted
				const recv = locateReceiverField(fragment, recvField, 0)
				const at =
					recv ??
					(pick ? { start: pick.start, end: pick.end } : locateTokenInFragment(fragment, quoted, 0))
				if (at)
					return {
						start: map.markedToSource(fragStart + at.start),
						end: Math.max(
							map.markedToSource(fragStart + at.end),
							map.markedToSource(fragStart + at.start) + 1
						),
					}
			}
			if (pick)
				return {
					start: map.markedToSource(fragStart + pick.start),
					end: Math.max(
						map.markedToSource(fragStart + pick.end),
						map.markedToSource(fragStart + pick.start) + 1
					),
				}
			const ranged = markedRangeForError(map.marked, parsed.clauses, {
				clauseIndex,
				clauseKind: kind,
				fragment,
				message,
			})
			if (ranged)
				return {
					start: map.markedToSource(ranged.start),
					end: Math.max(map.markedToSource(ranged.end), map.markedToSource(ranged.start) + 1),
				}
		}
	}
	// Fallback: whole-body offsets (adapter overrides with clause/template ranges).
	return { start: 0, end: Math.max(1, map.source.length) }
}

/**
 * Shared per-template editor analysis (diagnostics + hover + completion).
 *
 * Extracts visible bindings, interpolation exclusions, original clause
 * spans, and lazy row/member type resolution from the existing read/write
 * gates. Returns null for unsupported scopes or unresolvable sources
 * (unknown-source fallback: syntax diagnostics stay authoritative).
 */
/** Per-request shared parsed-entry memo (optimise-lq-langserv 3.5): one
 * parsed/mapped template analysis reused by diagnostics, hover, completion,
 * and navigation instead of each rescanning/reparsing. Keyed by exact body
 * text; the caller owns the map for exactly one request (never cross-request).
 * Public result containers stay fresh: callers must not mutate the returned
 * analysis (identity consumers read through it).
 */
export type ParsedEntryCache = Map<string, LqTemplateAnalysis | null>
export function createParsedEntryCache(): ParsedEntryCache {
	return new Map()
}
export function analyzeTemplateShared(
	body: string,
	resolve: ElementResolver,
	cache?: ParsedEntryCache
): LqTemplateAnalysis | null {
	if (cache) {
		if (cache.has(body)) return cache.get(body) ?? null
		const a = analyzeTemplate(body, resolve)
		cache.set(body, a)
		return a
	}
	return analyzeTemplate(body, resolve)
}
export function analyzeTemplate(body: string, resolve: ElementResolver): LqTemplateAnalysis | null {
	const read = analyzeSingleFrom(body)
	if (read) {
		const props = resolve(read.sourceIndex)
		if (!props) return null
		const typeString = `element[${[...props.keys()].join(', ') || 'unknown'}]`
		const map = mapMarkedToSource(body)
		let parsed: LqTemplateAnalysis['clauses'] | null = null
		try {
			const p = parseLqBody(map.marked, read.sourceIndex + 1)
			parsed = p.clauses.map((c) => ({
				index: c.index,
				kind: c.kind,
				span: c.span ?? { start: 0, end: 0 },
				fragmentStart: c.fragmentStart ?? 0,
				fragmentEnd: c.fragmentEnd ?? 0,
			}))
		} catch {
			parsed = null
		}
		if (!parsed) return null
		// Checked + declaring clauses: hover on the `from u` declaration resolves.
		const wanted = new Set([1, ...read.fragments.map((f) => f.index)])
		const clauses = parsed.filter((c) => wanted.has(c.index))
		return {
			kind: 'read',
			visibleVars: [read.rangeVar],
			clauses,
			interpolations: interpolationSpans(body),
			resolveVar: (name: string) => (name === read.rangeVar ? { props, typeString } : null),
			marked: map.marked,
			body,
		}
	}
	const write = analyzeWriteTemplate(body)
	if (write) {
		const bound = new Map<string, ElementProps>()
		for (const v of write.vars) {
			if (v.name.startsWith('on:') || v.name.startsWith('equals:')) continue
			if (v.placeholderIndex < 0) continue
			const props = resolve(v.placeholderIndex)
			if (!props) return null
			bound.set(v.name, props)
		}
		if (bound.size === 0) return null
		const map = mapMarkedToSource(body)
		let parsed: LqTemplateAnalysis['clauses'] | null = null
		try {
			const maxIdx = write.vars.reduce((m, v) => Math.max(m, v.placeholderIndex), 0)
			const p = parseLqBody(map.marked, maxIdx + 1)
			parsed = p.clauses.map((c) => ({
				index: c.index,
				kind: c.kind,
				span: c.span ?? { start: 0, end: 0 },
				fragmentStart: c.fragmentStart ?? 0,
				fragmentEnd: c.fragmentEnd ?? 0,
			}))
		} catch {
			parsed = null
		}
		if (!parsed) return null
		const wantedW = new Set([1, ...write.fragments.map((f) => f.index)])
		const clauses = parsed.filter((c) => wantedW.has(c.index))
		const typeStrings = new Map<string, string>()
		for (const [name, props] of bound)
			typeStrings.set(name, `element[${[...props.keys()].join(', ') || 'unknown'}]`)
		return {
			kind: write.op,
			visibleVars: [...bound.keys()],
			clauses,
			interpolations: interpolationSpans(body),
			resolveVar: (name: string) => {
				const props = bound.get(name)
				if (!props) return null
				return { props, typeString: typeStrings.get(name) ?? 'unknown' }
			},
			marked: map.marked,
			body,
		}
	}
	return null
}

/** Per-variable binding with symbol-backed members (additive; existing analysis untouched). */
export interface LqVarBinding {
	name: string
	placeholderIndex: number
	role: 'read' | 'target' | 'source'
	members: ReadonlyMap<string, { typeString: string; symbol?: unknown }>
	typeString: string
}

/** Symbol-aware template analysis: bindings + placeholder indexes per variable. */
export interface LqMemberAnalysis {
	kind: 'read' | 'update' | 'delete' | 'insert'
	bindings: LqVarBinding[]
	analysis: LqTemplateAnalysis
}

/**
 * Symbol-aware analysis over a member resolver: exposes per-variable member
 * symbols and placeholder indexes so property identity can resolve through
 * aliases, instantiations, and inherited declarations. Returns null where
 * `analyzeTemplate` would (unsupported scopes, unresolvable sources).
 */
export function analyzeTemplateWithMembers(
	body: string,
	resolve: (
		placeholderIndex: number
	) => ReadonlyMap<string, { typeString: string; symbol?: unknown }> | null
): LqMemberAnalysis | null {
	const read = analyzeSingleFrom(body)
	if (read) {
		const members = resolve(read.sourceIndex)
		if (!members) return null
		const base = analyzeTemplate(body, (i) =>
			i === read.sourceIndex ? new Map([...members].map(([k, v]) => [k, v.typeString])) : null
		)
		if (!base) return null
		return {
			kind: 'read',
			bindings: [
				{
					name: read.rangeVar,
					placeholderIndex: read.sourceIndex,
					role: 'read',
					members,
					typeString: `element[${[...members.keys()].join(', ') || 'unknown'}]`,
				},
			],
			analysis: base,
		}
	}
	const write = analyzeWriteTemplate(body)
	if (write) {
		const bindings: LqVarBinding[] = []
		for (const v of write.vars) {
			if (v.name.startsWith('on:') || v.name.startsWith('equals:')) continue
			if (v.placeholderIndex < 0) continue
			const members = resolve(v.placeholderIndex)
			if (!members) return null
			bindings.push({
				name: v.name,
				placeholderIndex: v.placeholderIndex,
				role: v.role,
				members,
				typeString: `element[${[...members.keys()].join(', ') || 'unknown'}]`,
			})
		}
		if (bindings.length === 0) return null
		const display = (i: number): ElementProps | null => {
			const b = bindings.find((x) => x.placeholderIndex === i)
			if (!b) return null
			return new Map([...b.members].map(([k, v]) => [k, v.typeString]))
		}
		const base = analyzeTemplate(body, display)
		if (!base) return null
		return { kind: write.op, bindings, analysis: base }
	}
	return null
}

/** Original-body spans of each `${...}` interpolation (balanced scan). */
export function interpolationSpans(body: string): { start: number; end: number }[] {
	const out: { start: number; end: number }[] = []
	let i = 0
	while (i < body.length) {
		if (body[i] === '$' && body[i + 1] === '{') {
			const start = i
			let depth = 1
			i += 2
			while (i < body.length && depth > 0) {
				if (body[i] === '{') depth++
				else if (body[i] === '}') depth--
				i++
			}
			out.push({ start, end: i })
		} else {
			i++
		}
	}
	return out
}

/** Cursor-local member context (`u.` / `u.na`) without a full expression parse. */
export interface LqMemberContext {
	/** Range variable (`u` in `u.na`). */
	rangeVar: string
	/** Partial member prefix (`na` in `u.na`, empty for `u.`). */
	partial: string
	/** Replacement span for the partial member (identifier-only, original-body offsets). */
	replacementStart: number
	replacementEnd: number
	/** Full member-expression start (after the range var, for QuickInfo spans). */
	memberStart: number
	memberEnd: number
	/** Clause the cursor is in. */
	clauseIndex: number
	kind: string
}

/** Direct range-variable/member hover target (`u` or `u.age`). */
export interface LqHoverTarget {
	kind: 'var' | 'member'
	/** Range variable. */
	rangeVar: string
	/** Member name (member kind only). */
	member: string | null
	/** Original-body token span to highlight. */
	start: number
	end: number
	/** Clause the token is in. */
	clauseIndex: number
	kind2: string
	/** Full dotted path for nested members (`address.city`). */
	fullPath?: string[] | undefined
}

function isIdentChar(ch: string): boolean {
	return /[A-Za-z0-9_]/.test(ch ?? '')
}

/**
 * Recover the cursor-local member context for `u.` / `u.na` (4.1).
 *
 * Structured-first (reads): nested paths and new scopes resolve through the
 * shared scope/type analysis. Legacy single-from handles writes only (scope
 * graphs are read-only in this change).
 */
export function findMemberContext(
	body: string,
	cursorBody: number,
	resolve: ElementResolver,
	rich?: RichTypeResolver
): (LqMemberContext & { analysis: LqTemplateAnalysis; structuredNames?: string[] }) | null {
	const structured = findMemberContextStructured(body, cursorBody, resolve, rich)
	if (structured) return structured
	return findMemberContextLegacy(body, cursorBody, resolve)
}

function findMemberContextLegacy(
	body: string,
	cursorBody: number,
	resolve: ElementResolver
): (LqMemberContext & { analysis: LqTemplateAnalysis }) | null {
	const analysis = analyzeTemplate(body, resolve)
	if (!analysis) return null
	const marked = analysis.marked
	// Map original-body cursor to marked-body cursor.
	const map = mapMarkedToSource(body)
	let cursorMarked = -1
	for (let m = 0; m <= marked.length; m++) {
		if (map.markedToSource(m) >= cursorBody) {
			cursorMarked = m
			break
		}
	}
	if (cursorMarked === -1) cursorMarked = marked.length
	// Excluded zones: interpolations.
	const interpMarked = interpolationSpans(marked)
	for (const s of interpMarked) {
		if (cursorMarked >= s.start && cursorMarked <= s.end) return null
	}
	// Quoted literals (source-level scan on the original body).
	if (inQuotedLiteral(body, cursorBody)) return null
	// Walk back: [partial][.]var — identifier chars then a dot.
	let end = cursorMarked
	while (end > 0 && isIdentChar(marked[end - 1])) end--
	const partialStart = end
	// Allow cursor inside/after the partial: partial runs to the cursor.
	let mEnd = cursorMarked
	while (mEnd < marked.length && isIdentChar(marked[mEnd])) mEnd++
	const partial = marked.slice(partialStart, cursorMarked)
	if (partial !== '' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(partial)) return null
	// The char before the partial must be a dot.
	const dotAt = partialStart - 1
	if (dotAt < 0 || marked[dotAt] !== '.') return null
	// The var before the dot must be a bare identifier.
	const varEnd = dotAt
	let varStart = varEnd
	while (varStart > 0 && isIdentChar(marked[varStart - 1])) varStart--
	const rangeVar = marked.slice(varStart, varEnd)
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(rangeVar)) return null
	if (!analysis.visibleVars.includes(rangeVar)) return null
	// Only direct members: no second dot (deeper chains decline).
	if (varStart > 0 && marked[varStart - 1] === '.') return null
	if (mEnd < marked.length && marked[mEnd] === '.' && isIdentChar(marked[mEnd + 1] ?? ''))
		return null
	// Cursor must be in a checked clause for this var (clause visibility).
	const clause = clauseAtMarked(analysis, dotAt)
	if (!clause) return null
	const bound = analysis.resolveVar(rangeVar)
	if (!bound) return null
	// Original-body offsets for the replacement span (identifier only).
	const replStart = map.markedToSource(partialStart)
	const replEnd = map.markedToSource(cursorMarked)
	const memStart = map.markedToSource(dotAt + 1)
	const memEnd = map.markedToSource(mEnd)
	return {
		rangeVar,
		partial,
		replacementStart: replStart,
		replacementEnd: Math.max(replEnd, replStart),
		memberStart: memStart,
		memberEnd: Math.max(memEnd, memStart),
		clauseIndex: clause.index,
		kind: clause.kind,
		analysis,
	}
}

/**
 * Find a direct range-var or member hover target at an original-body offset.
 *
 * Structured-first (reads); legacy handles writes only.
 */
export function findHoverTarget(
	body: string,
	cursorBody: number,
	resolve: ElementResolver,
	rich?: RichTypeResolver
): (LqHoverTarget & { analysis: LqTemplateAnalysis; hoverType?: string }) | null {
	const structured = findHoverTargetStructured(body, cursorBody, resolve, rich)
	if (structured) return structured
	return findHoverTargetLegacy(body, cursorBody, resolve)
}

function findHoverTargetLegacy(
	body: string,
	cursorBody: number,
	resolve: ElementResolver
): (LqHoverTarget & { analysis: LqTemplateAnalysis }) | null {
	const analysis = analyzeTemplate(body, resolve)
	if (!analysis) return null
	const map = mapMarkedToSource(body)
	let cursorMarked = -1
	for (let m = 0; m <= markedLen(analysis); m++) {
		if (map.markedToSource(m) >= cursorBody) {
			cursorMarked = m
			break
		}
	}
	if (cursorMarked === -1) cursorMarked = markedLen(analysis)
	for (const s of interpolationSpans(analysis.marked)) {
		if (cursorMarked >= s.start && cursorMarked <= s.end) return null
	}
	if (inQuotedLiteral(body, cursorBody)) return null
	const marked = analysis.marked
	// Expand to the identifier under the cursor.
	let s = cursorMarked
	let e = cursorMarked
	while (s > 0 && isIdentChar(marked[s - 1])) s--
	while (e < marked.length && isIdentChar(marked[e])) e++
	if (s >= e) return null
	const ident = marked.slice(s, e)
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ident)) return null
	const clause = clauseAtMarked(analysis, s)
	if (!clause) return null
	// Member position: `u.age` — ident preceded by `var.`.
	if (s > 0 && marked[s - 1] === '.') {
		const vEnd = s - 1
		let vStart = vEnd
		while (vStart > 0 && isIdentChar(marked[vStart - 1])) vStart--
		const rangeVar = marked.slice(vStart, vEnd)
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(rangeVar)) return null
		if (!analysis.visibleVars.includes(rangeVar)) return null
		if (vStart > 0 && marked[vStart - 1] === '.') return null
		// Trailing deeper chain declines: `u.a.b` — cursor on `a` with `.b` after.
		let after = e
		while (after < marked.length && marked[after] === ' ') after++
		if (marked[after] === '.') return null
		const bound = analysis.resolveVar(rangeVar)
		if (!bound) return null
		const start = map.markedToSource(s)
		const end = map.markedToSource(e)
		return {
			kind: 'member',
			rangeVar,
			member: ident,
			start,
			end: Math.max(end, start + 1),
			clauseIndex: clause.index,
			kind2: clause.kind,
			analysis,
		}
	}
	// Var position: bare `u` visible here (not a member prop, not a key).
	if (!analysis.visibleVars.includes(ident)) return null
	// Preceded by a dot -> member prop handled above (or deeper chain).
	if (s > 0 && marked[s - 1] === '.') return null
	const bound = analysis.resolveVar(ident)
	if (!bound) return null
	const start = map.markedToSource(s)
	const end = map.markedToSource(e)
	return {
		kind: 'var',
		rangeVar: ident,
		member: null,
		start,
		end: Math.max(end, start + 1),
		clauseIndex: clause.index,
		kind2: clause.kind,
		analysis,
	}
}

function markedLen(analysis: LqTemplateAnalysis): number {
	return analysis.marked.length
}

function clauseAtMarked(
	analysis: LqTemplateAnalysis,
	markedOffset: number
): LqTemplateAnalysis['clauses'][number] | null {
	const map = mapMarkedToSource(analysis.body)
	const bodyOff = map.markedToSource(markedOffset)
	// Clauses are stored in original-body coordinates: find the clause whose
	// marked span contains the marked offset directly.
	const marked = analysis.marked
	void marked
	void bodyOff
	// Re-derive marked clause spans from the analysis body parse.
	try {
		const parsed = parseLqBody(analysis.marked, 64)
		for (const c of parsed.clauses) {
			const fs = c.fragmentStart ?? c.span?.start ?? 0
			const fe = c.fragmentEnd ?? c.span?.end ?? analysis.marked.length
			const cs = c.span?.start ?? 0
			const ce = c.span?.end ?? analysis.marked.length
			if (markedOffset >= fs && markedOffset <= fe) return matchAnalysisClause(analysis, c.index)
			if (markedOffset >= cs && markedOffset <= ce) return matchAnalysisClause(analysis, c.index)
		}
	} catch {
		return null
	}
	return null
}

function matchAnalysisClause(
	analysis: LqTemplateAnalysis,
	index: number
): LqTemplateAnalysis['clauses'][number] | null {
	return analysis.clauses.find((c) => c.index === index) ?? null
}

/** True when the original-body offset is inside a quoted literal. */
function inQuotedLiteral(body: string, offset: number): boolean {
	let quote: string | null = null
	let i = 0
	while (i < body.length && i < offset) {
		const ch = body[i]
		if (quote === null) {
			if (ch === '"' || ch === "'" || ch === '`') quote = ch
		} else if (ch === '\\') {
			i++
		} else if (ch === quote) {
			quote = null
		}
		i++
	}
	// Inside a literal when a quote is still open at the cursor, or the
	// cursor sits directly on a quote character.
	if (quote !== null) return true
	const at = body[offset]
	return at === '"' || at === "'"
}
function structuredAnalysisFor(
	body: string,
	resolve: ElementResolver,
	rich?: RichTypeResolver
): { q: ReturnType<typeof analyzeQuery>; adapted: LqTemplateAnalysis } | null {
	try {
		const useRich = rich ?? handlesForResolver(resolve)
		let graph: ReturnType<typeof buildScopeGraph> = null
		try {
			graph = buildScopeGraph(body, useRich)
		} catch {
			graph = null
		}
		if (!graph) return null
		try {
			enrichScopeGraph(graph)
		} catch {
			/* raw graph stands */
		}
		const q = analyzeQuery(body, useRich)
		// analyzeQuery re-enriches internally; prefer its graph when present.
		const g = q?.graph ?? graph
		if (!g) return null
		const clauses = g.clauses.map((c) => {
			const map = mapMarkedToSource(body)
			let span: ClauseSpan = { start: 0, end: 0 }
			let fs = 0
			let fe = 0
			try {
				const p = parseLqBody(map.marked, 64)
				const hit = p.clauses.find((x) => x.index === c.clauseIndex)
				if (hit) {
					span = hit.span ?? span
					fs = hit.fragmentStart ?? fs
					fe = hit.fragmentEnd ?? fe
				}
			} catch {
				/* keep */
			}
			return { index: c.clauseIndex, kind: c.kind, span, fragmentStart: fs, fragmentEnd: fe }
		})
		const visible = new Set<string>()
		for (const c of g.clauses) for (const b of c.before) visible.add(b.name)
		for (const c of g.clauses) for (const b of c.after) visible.add(b.name)
		const adapted: LqTemplateAnalysis = {
			kind: 'read',
			visibleVars: [...visible],
			clauses,
			interpolations: interpolationSpans(body),
			resolveVar: (name: string) => {
				const b = g.bindings.find((x) => x.name === name)
				if (!b) return null
				if (b.type.kind === 'object') {
					// Lazy props (optimise-lq-langserv 2.3): keys() enumerates
					// names without rendering; get() materializes the single
					// requested member's display on access.
					const m = new Map<string, string>()
					for (const mn of b.type.memberNames()) m.set(mn, 'unknown')
					const origGet = m.get.bind(m)
					m.get = (k: string): string | undefined => {
						if (!m.has(k)) return undefined
						try {
							const d = b.type.lookupMember(k)
							if (d) {
								const rendered = d.type.display
								origGet(k) // keep map shape; value refresh below
								m.set(k, rendered)
								return rendered
							}
						} catch {
							/* placeholder stands */
						}
						return origGet(k)
					}
					return { props: m, typeString: b.type.display }
				}
				return { props: new Map(), typeString: b.type.display }
			},
			marked: g.marked,
			body,
		}
		return { q: q ?? analyzeQuery(body, useRich), adapted }
	} catch {
		return null
	}
}
function findMemberContextStructured(
	body: string,
	cursorBody: number,
	resolve: ElementResolver,
	rich?: RichTypeResolver
): (LqMemberContext & { analysis: LqTemplateAnalysis; structuredNames?: string[] }) | null {
	const s = structuredAnalysisFor(body, resolve, rich)
	if (!s?.q) return null
	const hits = s.q.completeAt(cursorBody)
	if (hits.length === 0) return null
	// The shared analysis already walks the full qualifier chain
	// (`u.address.ci` -> base `u`, path [`address`], partial `ci`), including
	// nullable/union unwrapping and grouping keys. Recover the base binding
	// from the body text: walk back past every `.ident` qualifier to the
	// leading identifier (outermost wins, so `u.address.ci` yields `u`).
	let cur = cursorBody
	while (cur > 0 && /[A-Za-z0-9_]/.test(body[cur - 1] ?? '')) cur--
	const partial = body.slice(cur, cursorBody)
	let p = cur
	let rangeVar: string | null = null
	while (p > 0 && body[p - 1] === '.') {
		p--
		let q2 = p
		while (q2 > 0 && /[A-Za-z0-9_]/.test(body[q2 - 1] ?? '')) q2--
		const ident = body.slice(q2, p)
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ident)) return null
		rangeVar = ident
		p = q2
	}
	if (rangeVar === null) return null
	// Clause via parse.
	let clauseIndex = 1
	let kind = 'select'
	try {
		const map = mapMarkedToSource(body)
		const parsed = parseLqBody(map.marked, 64)
		for (const c of parsed.clauses) {
			const fs = c.fragmentStart ?? 0
			const fe = c.fragmentEnd ?? map.marked.length
			const sOff = map.markedToSource(fs)
			const eOff = map.markedToSource(fe)
			if (cursorBody >= sOff && cursorBody <= eOff) {
				clauseIndex = c.index
				kind = c.kind
			}
		}
	} catch {
		/* keep */
	}
	return {
		rangeVar,
		partial,
		replacementStart: hits[0].replacementStart,
		replacementEnd: hits[0].replacementEnd,
		memberStart: hits[0].replacementStart,
		memberEnd: hits[0].replacementEnd,
		clauseIndex,
		kind,
		analysis: s.adapted,
		structuredNames: hits.map((m) => m.name),
	}
}
function findHoverTargetStructured(
	body: string,
	cursorBody: number,
	resolve: ElementResolver,
	rich?: RichTypeResolver
): (LqHoverTarget & { analysis: LqTemplateAnalysis; hoverType?: string }) | null {
	const s = structuredAnalysisFor(body, resolve, rich)
	if (!s?.q) return null
	const h = s.q.hoverAt(cursorBody)
	if (!h) return null
	const isMember = h.label.includes('.')
	let clauseIndex = 1
	let kind2 = 'select'
	try {
		const map = mapMarkedToSource(body)
		const parsed = parseLqBody(map.marked, 64)
		for (const c of parsed.clauses) {
			const fs = c.fragmentStart ?? 0
			const fe = c.fragmentEnd ?? map.marked.length
			const sOff = map.markedToSource(fs)
			const eOff = map.markedToSource(fe)
			if (cursorBody >= sOff && cursorBody <= eOff) {
				clauseIndex = c.index
				kind2 = c.kind
			}
		}
	} catch {
		/* keep */
	}
	if (isMember) {
		// Hover labels render the full member path (`u.address.city: string`);
		// the hovered token is the LAST segment, while the binding is the
		// leading base. Split on the last dot, not the first.
		const colon = h.label.indexOf(':')
		const pathText = colon === -1 ? h.label.trim() : h.label.slice(0, colon).trim()
		const dot = pathText.lastIndexOf('.')
		if (dot === -1) return null
		const rangeVar = pathText.slice(0, dot).split('.')[0]
		const member = pathText.slice(dot + 1).trim()
		if (!rangeVar || !member) return null
		const fullPath = pathText.split('.').slice(1)
		return {
			kind: 'member',
			rangeVar,
			member,
			start: h.start,
			end: h.end,
			clauseIndex,
			kind2,
			analysis: s.adapted,
			fullPath,
			hoverType: h.typeDisplay ?? h.label.split(':').slice(1).join(':').trim(),
		}
	}
	const rangeVar = h.label.split(':')[0].trim()
	return {
		kind: 'var',
		rangeVar,
		member: null,
		start: h.start,
		end: h.end,
		clauseIndex,
		kind2,
		analysis: s.adapted,
	}
}
