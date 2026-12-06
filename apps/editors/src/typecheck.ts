/**
 * Placeholder-aware checking for single-`from` queries (task 4.x).
 *
 * Resolves each `${src}` in `in` position through a caller-supplied element
 * resolver (the TS Server plugin wires it to the real `ts.Program`; tests
 * pass a stub), binds the range variable to that element type inside
 * `where`/`orderby`/`select` fragments, and reports:
 *
 *  - unknown member access (`u.nam`) reusing the runtime `checkIdents`
 *    error-string shape verbatim (`lq: clause N (kind) unknown range
 *    variable '<name>' (visible: ...) ...`) so Problems-panel text matches
 *    what the runtime tag throws for unresolvable names;
 *  - comparison operand mismatches (`u.age != 'Finance'` with `age: number`)
 *    naming both types (`number` vs `string`).
 *
 * Placeholders in value position are opaque spans -- never checked, never
 * interpolated. Scope is single-`from` only: group aliases (`g.key`/`g.count`)
 * and multi-source/join scoping are out of scope and skipped (no
 * diagnostics), owned by the follow-up.
 */

import {
	expandReceiverBody,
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

export interface LqTypeDiagnostic {
	start: number
	end: number
	message: string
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
): string[] {
	const errors: string[] = []
	// Value-position placeholders lower to `0` (opaque + skipped): `!= 0`
	// keeps the comparison parseable without flagging the placeholder.
	const NUL = String.fromCharCode(0)
	// Receiver shorthand (`u.{ id, ... }`) is not a JS expression: expand it
	// to the ordinary object form first so unknown members (`u.nam`) report
	// exactly as they do for `select { nam: u.nam }`. Malformed bodies stay
	// unexpanded and fail the parse below silently, as before.
	const selectFrag = expandReceiverSelect(fragment, rangeVar)
	const lowered = selectFrag.replace(new RegExp(`${NUL}\\d+${NUL}`, 'g'), '0')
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
	const literalKind = (node: { type?: string; value?: unknown }): string | null => {
		if (node?.type !== 'Literal') return null
		const v = (node as { value?: unknown }).value
		if (typeof v === 'string') return 'string'
		if (typeof v === 'number') return 'number'
		if (typeof v === 'boolean') return 'boolean'
		if (v === null) return 'null'
		return null
	}
	const memberType = (node: unknown): string | null => {
		const n = node as { type?: string; object?: unknown; property?: unknown; computed?: boolean }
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
					errors.push(failUnknown(`${rangeVar}.${prop}`))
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
				errors.push(
					`lq: clause ${clauseIndex} (${kind}) type mismatch: ${pair[0]} vs ${pair[1]}: \`${fragment.trim()}\``
				)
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
): string[] {
	const visible = [...bound.keys()]
	if (visible.length <= 1) {
		const sole = visible[0]
		if (!sole) return []
		return checkFragment(fragment, sole, bound.get(sole) as ElementProps, clauseIndex, kind)
	}
	const errors: string[] = []
	const NUL = String.fromCharCode(0)
	const lowered = fragment.replace(new RegExp(`${NUL}\\d+${NUL}`, 'g'), '0')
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
				errors.push(failUnknown(prop !== null ? `${base}.${prop}` : base))
			} else if (base !== null && visible.includes(base)) {
				const props = bound.get(base)
				const prop = memberProp({
					property: (n as { property?: unknown }).property,
					computed: (n as { computed?: boolean }).computed,
				})
				if (prop !== null && props && !props.has(prop) && !JS_GLOBALS.has(prop)) {
					errors.push(failUnknown(`${base}.${prop}`))
				}
			}
		}
		if (n.type === 'Identifier') {
			const name = (n as { name?: unknown }).name
			if (
				typeof name === 'string' &&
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
				if (!isMemberProp && !isObjKey) errors.push(failUnknown(name))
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
): Array<{ clauseIndex: number; kind: string; message: string }> | null {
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
	const out: Array<{ clauseIndex: number; kind: string; message: string }> = []
	// Join keys check FIRST (clause 1, both range vars visible): an unknown
	// range var in either key names the variable plus the visible pair —
	// verbatim with the runtime `validateWriteTemplate` shape.
	for (const v of scope.vars) {
		const sep = v.name.indexOf(':')
		if (sep === -1) continue
		const kind = v.name.slice(0, sep)
		if (kind !== 'on' && kind !== 'equals') continue
		const frag = v.name.slice(sep + 1)
		for (const message of checkFragmentPair(frag, bound, 1, kind)) {
			out.push({ clauseIndex: 1, kind, message })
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
			for (const message of checkFragment(f.text, sole, props, f.index, f.kind)) {
				out.push({ clauseIndex: f.index, kind: f.kind, message })
			}
		} else {
			for (const message of checkFragmentPair(f.text, bound, f.index, f.kind)) {
				out.push({ clauseIndex: f.index, kind: f.kind, message })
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
					out.push({
						clauseIndex: f.index,
						kind: f.kind,
						message:
							`lq: clause ${f.index} (${f.kind}) unknown selected property '${key}' ` +
							`(known: ${(known as string[]).join(', ') || '(none)'}) — check the target type: ` +
							`\`${f.text.trim()}\``,
					})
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

export function checkSingleFromTemplate(
	body: string,
	resolve: ElementResolver
): Array<{ clauseIndex: number; kind: string; message: string }> {
	const plan = analyzeSingleFrom(body)
	if (!plan) return []
	const props = resolve(plan.sourceIndex)
	if (!props) return []
	const out: Array<{ clauseIndex: number; kind: string; message: string }> = []
	for (const f of plan.fragments) {
		for (const message of checkFragment(f.text, plan.rangeVar, props, f.index, f.kind)) {
			out.push({ clauseIndex: f.index, kind: f.kind, message })
		}
	}
	return out
}
