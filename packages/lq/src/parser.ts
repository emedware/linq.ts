/**
 * Shared parser for the `lq` comprehension DSL.
 *
 * Single grammar source for:
 *  - the runtime tag (`index.ts`),
 *  - the build plugin (`plugin.ts`, validate-only + compile),
 *  - editor grammars (`grammars.ts`, via `grammar-def.ts`),
 *  - the language server (`packages/lq-ls`).
 *
 * Template model: the tag interleaves `strings` with NUL markers
 * `\0${i}\0` so every `${...}` placeholder keeps its value index.
 * Sources (`in` position) consume a placeholder structurally; value
 * placeholders inside expression fragments lower to bound parameters
 * (never text-interpolated).
 */
import { GRAMMAR_DEF } from './grammar-def'

export interface ClauseSpan {
	/** Start offset of the clause (inclusive, UTF-16 code units). */
	start: number
	/** End offset of the clause (exclusive, UTF-16 code units). */
	end: number
}

export interface ParsedClause {
	/** 1-based clause index (first `from` is clause 1). */
	index: number
	kind: string
	/** Raw fragment text with NUL markers intact (not trimmed of markers). */
	text: string
	/** Additive marked-body span of the whole clause (keyword through end). */
	span?: ClauseSpan
	/**
	 * Additive marked-body span of the clause fragment only (after the
	 * keyword). `text === marked.slice(fragmentStart, fragmentEnd)` when set.
	 */
	fragmentStart?: number
	fragmentEnd?: number
}

export interface ParsedQuery {
	clauses: ParsedClause[]
	/** Highest `${i}` index referenced by any marker. */
	maxPlaceholder: number
}

/** Error carrying the clause index + offending fragment, per diagnostics spec. */
export class LqSyntaxError extends Error {
	/** Additive structured location (token/expression or clause range). */
	public location?: LqSourceLocation
	constructor(
		public clauseIndex: number,
		public clauseKind: string,
		public fragment: string,
		message: string,
		location?: LqSourceLocation
	) {
		super(message)
		this.name = 'LqSyntaxError'
		if (location) this.location = location
	}
}

/** Structured token/fragment location attached to validation errors (additive). */
export interface LqSourceLocation {
	/** 1-based clause index the error belongs to. */
	clauseIndex: number
	/** Clause kind (`where`, `select`, `on`, ...). */
	clauseKind: string
	/** Marked-body offset of the offending token/expression (inclusive). */
	start: number
	/** Marked-body offset of the offending token/expression (exclusive). */
	end: number
}

/** Offending-token span inside a fragment (fragment-relative offsets). */
export interface FragmentTokenSpan {
	/** Fragment-relative start (inclusive). */
	start: number
	/** Fragment-relative end (exclusive). */
	end: number
}

/** Locate `token` in `fragment` at `occurrence` (0-based) — empty span when absent. */
export function locateTokenInFragment(
	fragment: string,
	token: string,
	occurrence = 0
): FragmentTokenSpan | null {
	if (token.length === 0) return null
	let seen = -1
	let from = 0
	while (from <= fragment.length) {
		const at = fragment.indexOf(token, from)
		if (at === -1) return null
		seen++
		if (seen === occurrence) return { start: at, end: at + token.length }
		from = at + Math.max(1, token.length)
	}
	return null
}

/**
 * Marked-body range for a validation error (token/expression when locatable,
 * otherwise the offending clause). Pure additive helper shared by the build
 * plugin and editor analysis: never throws, never changes messages.
 *
 * - Clause identity comes from `error.clauseIndex` (preferred) or
 *   `error.clauseKind` + fragment match; merged write heads map to the
 *   ORIGINAL head clause (clause 1), not the merged text.
 * - Token refinement extracts the quoted name (`'u.nam'`) for unknown
 *   range-variable/property diagnostics and locates its first occurrence in
 *   the original clause fragment. Duplicate-field diagnostics stay
 *   clause-level (the offending occurrence is ambiguous).
 * - Returns null only when no clause can be located (template fallback).
 */
export function markedRangeForError(
	marked: string,
	clauses: ParsedClause[],
	error: { clauseIndex: number; clauseKind: string; fragment: string; message: string }
): { start: number; end: number } | null {
	let clause: ParsedClause | undefined
	if (Number.isInteger(error.clauseIndex) && error.clauseIndex >= 1) {
		clause = clauses.find((c) => c.index === error.clauseIndex)
	}
	if (!clause && error.clauseKind) {
		clause = clauses.find((c) => c.kind === error.clauseKind)
	}
	if (!clause) return null
	const fragStart = clause.fragmentStart ?? clause.span?.start ?? 0
	const fragEnd = clause.fragmentEnd ?? clause.span?.end ?? marked.length
	const fragText = marked.slice(fragStart, fragEnd)
	const clauseRange = { start: fragStart, end: fragEnd }
	if (/duplicate/i.test(error.message)) return clauseRange
	const quoted = error.message.match(/'([^']+)'/)
	if (quoted) {
		const token = quoted[1]
		const span = locateTokenInFragment(fragText, token, 0)
		if (span) return { start: fragStart + span.start, end: fragStart + span.end }
		// Fall through to clause range when the quoted name is not in the
		// original fragment (e.g. merged-head or rewritten text).
		return clauseRange
	}
	return clauseRange
}

function isIdentChar(ch: string): boolean {
	return /[A-Za-z0-9_]/.test(ch)
}

/** Mask string/template literals so clause scanning never splits inside them. */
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

/** Find top-level `equals` (the join contextual keyword, not `==`/`=>`). Member spellings (`s.equals`) keep expression roles: a `.` on either side blocks the split. */
export function splitTopLevelEquals(text: string): [string, string] | null {
	const masked = maskStrings(text)
	let depthParen = 0
	let depthBracket = 0
	let depthBrace = 0
	for (let i = 0; i < text.length; i++) {
		if (masked[i] === ' ') continue
		const ch = masked[i]
		if (ch === '(') depthParen++
		else if (ch === ')') depthParen--
		else if (ch === '[') depthBracket++
		else if (ch === ']') depthBracket--
		else if (ch === '{') depthBrace++
		else if (ch === '}') depthBrace--
		if (depthParen !== 0 || depthBracket !== 0 || depthBrace !== 0) continue
		if (
			text.startsWith('equals', i) &&
			(i === 0 || (!isIdentChar(text[i - 1]) && text[i - 1] !== '.')) &&
			(i + 6 >= text.length || (!isIdentChar(text[i + 6]) && text[i + 6] !== '.'))
		) {
			return [text.slice(0, i), text.slice(i + 6)]
		}
	}
	return null
}

function matchKeywordAt(_text: string, masked: string, pos: number, kw: string): boolean {
	if (!masked.startsWith(kw, pos)) return false
	if (pos > 0 && (isIdentChar(masked[pos - 1]) || masked[pos - 1] === '.')) return false
	const after = pos + kw.length
	if (after < masked.length && isIdentChar(masked[after])) return false
	if (kw === 'from' || kw === 'join' || kw === 'group' || kw === 'let') {
		const rest = masked.slice(after)
		if (kw === 'let') {
			return /\s+[A-Za-z_]/.test(rest)
		}
		if (kw === 'group') {
			return true
		}
		return /\s+[A-Za-z_]/.test(rest)
	}
	if (kw === 'update') {
		// `update <var> in ${...}` (+ optional ` from s in ${...}` on insert heads
		// handled under `insert` below) — bare `update` with no variable follows
		// expression rules so `u.update` / `{ update: … }` never split clauses.
		return /\s+[A-Za-z_][A-Za-z0-9_]*\s+in\b/.test(masked.slice(after))
	}
	if (kw === 'delete') {
		// `delete <var> in ${...}` — same member/object-key guard as `update`.
		return /\s+[A-Za-z_][A-Za-z0-9_]*\s+in\b/.test(masked.slice(after))
	}
	if (kw === 'insert') {
		// `insert in ${...}` (+ optional ` from s in ${...}` second head) —
		// no range variable on the head itself. `from` also lexes (see
		// `mergeWriteSourceFrom`): after an `insert` clause the source
		// `from` is consumed as a head continuation, not a read clause.
		const rest = masked.slice(after)
		return /\s+in\b/.test(rest)
	}
	if (kw === 'where' || kw === 'select' || kw === 'orderby') return true
	return true
}

interface Boundary {
	index: number
	kind: string
}

/** Locate clause boundaries at paren/bracket/brace depth 0. */
function findBoundaries(body: string): Boundary[] {
	const masked = maskStrings(body)
	const found: Boundary[] = []
	let depthParen = 0
	let depthBracket = 0
	let depthBrace = 0
	for (let i = 0; i < body.length; i++) {
		const m = masked[i]
		if (m === ' ') continue
		const ch = masked[i]
		if (ch === '(') {
			depthParen++
			continue
		}
		if (ch === ')') {
			depthParen--
			continue
		}
		if (ch === '[') {
			depthBracket++
			continue
		}
		if (ch === ']') {
			depthBracket--
			continue
		}
		if (ch === '{') {
			depthBrace++
			continue
		}
		if (ch === '}') {
			depthBrace--
			continue
		}
		if (depthParen !== 0 || depthBracket !== 0 || depthBrace !== 0) continue
		if (body.charCodeAt(i) === 0) continue
		for (const kw of GRAMMAR_DEF.clauses) {
			if (matchKeywordAt(body, masked, i, kw)) {
				found.push({ index: i, kind: kw })
				break
			}
		}
	}
	return found
}

function placeholderIndexAt(text: string, pos: number): number | null {
	if (text.charCodeAt(pos) !== 0) return null
	const end = text.indexOf('\0', pos + 1)
	if (end === -1) return null
	const n = Number(text.slice(pos + 1, end))
	return Number.isInteger(n) ? n : null
}

/** Split `from <var> in <src>` — src must be exactly one placeholder. */
export function splitFromFragment(fragment: string): { rangeVar: string; source: string } | null {
	const masked = maskStrings(fragment)
	let depthParen = 0
	let depthBracket = 0
	let depthBrace = 0
	for (let i = 0; i < fragment.length; i++) {
		if (masked[i] === ' ') continue
		const ch = masked[i]
		if (ch === '(') depthParen++
		else if (ch === ')') depthParen--
		else if (ch === '[') depthBracket++
		else if (ch === ']') depthBracket--
		else if (ch === '{') depthBrace++
		else if (ch === '}') depthBrace--
		if (depthParen !== 0 || depthBracket !== 0 || depthBrace !== 0) continue
		if (
			fragment.startsWith('in', i) &&
			(i === 0 || (!isIdentChar(fragment[i - 1]) && fragment[i - 1] !== '.')) &&
			(i + 2 >= fragment.length || (!isIdentChar(fragment[i + 2]) && fragment[i + 2] !== '.'))
		) {
			const rangeVar = fragment.slice(0, i).trim()
			const source = fragment.slice(i + 2).trim()
			if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(rangeVar)) return null
			return { rangeVar, source }
		}
	}
	return null
}

/** Split `update <var> in <target>` / `delete <var> in <target>` head fragments. */
export function splitWriteTargetFragment(
	fragment: string
): { rangeVar: string; source: string } | null {
	return splitFromFragment(fragment)
}

/**
 * Merge a source-side `from <var> in <src>` clause back into a preceding
 * write head (`insert` single-source form, or source-driven
 * `update`/`delete` heads per the lq-source-driven-writes spec): the lexer
 * splits `… from s in ${src}` into a head clause plus a `from` clause — but
 * inside a WRITE template that `from` is the source head continuation, not a
 * read source. Returns the merged head text plus the number of extra clauses
 * consumed (0 when the next clause is not a source continuation).
 */
export function mergeWriteSourceFrom(
	headText: string,
	tail: { index: number; kind: string; text: string }[]
): { headText: string; consumed: number } {
	if (tail.length === 0 || tail[0].kind !== 'from') return { headText, consumed: 0 }
	const parts = splitFromFragment(tail[0].text.trim())
	if (!parts) return { headText, consumed: 0 }
	// `update`/`delete` heads only merge a `from` tail carrying the join keys
	// (`on … equals …`): the spec fixes the join to the head line, and a bare
	// second `from` must stay a separate clause so `validateWriteClauses`
	// rejects it with a clause-index diagnostic. `insert` keeps the keyless
	// continuation, so probe which head we are on. Head text at this point is
	// the trimmed clause text WITHOUT the keyword (`parseLqBody` strips it),
	// so `update`/`delete` heads start with `<var> in …` while `insert` heads
	// start with `in …` (see `splitInsertHeadFragment` handling).
	const headKind = headText.trim().startsWith('in') ? 'insert' : 'other'
	if (headKind !== 'insert' && findTopLevelOn(tail[0].text) === -1) return { headText, consumed: 0 }
	return { headText: `${headText} from ${parts.rangeVar} in ${parts.source}`, consumed: 1 }
}

/**
 * Backward-compatible alias: insert-only call sites keep working.
 */
export function mergeInsertSourceFrom(
	headText: string,
	tail: { index: number; kind: string; text: string }[]
): { headText: string; consumed: number } {
	return mergeWriteSourceFrom(headText, tail)
}

/**
 * Split an `insert in <target> [from <var> in <source>]` head fragment.
 * The target occupies the primary position; an optional `from` tail names
 * the readable insertion source (exactly one `${...}` placeholder).
 */
export function splitInsertHeadFragment(fragment: string): {
	target: string
	sourceVar: string | null
	source: string | null
} | null {
	// `insert in <target> [from <var> in <source>]`: strip the leading target
	// `in` FIRST, then the remainder is `<target> [from <var> in <source>]`.
	// Without a `from`, the whole remainder is the target.
	const headTail = fragment.trim()
	const withoutIn = headTail.startsWith('in') ? headTail.slice(2).trim() : headTail
	const fromAt = findTopLevelFrom(withoutIn)
	if (fromAt === -1) {
		if (!withoutIn) return null
		return { target: withoutIn, sourceVar: null, source: null }
	}
	const target = withoutIn.slice(0, fromAt).trim()
	const tail = withoutIn.slice(fromAt).trim()
	// `tail` starts with the source `from` keyword — strip it before the
	// range split (`splitFromFragment` expects `<var> in <src>`).
	const tailWithoutFrom = tail.startsWith('from') ? tail.slice(4).trim() : tail
	const parts = splitFromFragment(tailWithoutFrom)
	if (!parts) return null
	if (!target) return null
	return { target, sourceVar: parts.rangeVar, source: parts.source }
}

/**
 * Split an `update <var> in <target> [from <svar> in <src> on <tk> equals <sk>]`
 * or `delete …` head fragment. Single-target heads return the range var plus
 * the target text; source-driven heads additionally return the source variable,
 * source text, and the `on`/`equals` key pair. Top-level scanning is
 * depth/mask aware with member guards, so `u.on` / `s.equals` member
 * spellings stay expression roles (they never split as keywords).
 */
export function splitUpdateDeleteHeadFragment(fragment: string): {
	rangeVar: string
	target: string
	sourceVar: string | null
	source: string | null
	targetKey: string | null
	sourceKey: string | null
} | null {
	const head = splitFromFragment(fragment.trim())
	if (!head) return null
	const fromAt = findTopLevelFrom(head.source)
	if (fromAt === -1)
		return {
			rangeVar: head.rangeVar,
			target: head.source,
			sourceVar: null,
			source: null,
			targetKey: null,
			sourceKey: null,
		}
	const target = head.source.slice(0, fromAt).trim()
	const tail = head.source.slice(fromAt).trim()
	const tailWithoutFrom = tail.startsWith('from') ? tail.slice(4).trim() : tail
	const parts = splitFromFragment(tailWithoutFrom)
	if (!parts) return null
	const onAt = findTopLevelOn(parts.source)
	if (onAt === -1) return null
	const source = parts.source.slice(0, onAt).trim()
	const afterOn = parts.source.slice(onAt + 2)
	const eq = splitTopLevelEquals(afterOn)
	if (!eq) return null
	const targetKey = eq[0].trim()
	const sourceKey = eq[1].trim()
	if (!target || !source || !targetKey || !sourceKey) return null
	return {
		rangeVar: head.rangeVar,
		target,
		sourceVar: parts.rangeVar,
		source,
		targetKey,
		sourceKey,
	}
}

/** Index of the top-level `on` word, or -1 (depth/mask aware, member-guarded). */
export function findTopLevelOn(fragment: string): number {
	const masked = maskStrings(fragment)
	let depthParen = 0
	let depthBracket = 0
	let depthBrace = 0
	let i = 0
	while (i < fragment.length) {
		// NUL placeholder spans (`\0i\0`) are opaque: skip them so a marker
		// never participates in a keyword match.
		if (fragment.charCodeAt(i) === 0) {
			const end = fragment.indexOf('\0', i + 1)
			i = end === -1 ? fragment.length : end + 1
			continue
		}
		if (masked[i] === ' ') {
			i++
			continue
		}
		const ch = masked[i]
		if (ch === '(') depthParen++
		else if (ch === ')') depthParen--
		else if (ch === '[') depthBracket++
		else if (ch === ']') depthBracket--
		else if (ch === '{') depthBrace++
		else if (ch === '}') depthBrace--
		if (depthParen !== 0 || depthBracket !== 0 || depthBrace !== 0) {
			i++
			continue
		}
		if (
			fragment.startsWith('on', i) &&
			(i === 0 || (!isIdentChar(fragment[i - 1]) && fragment[i - 1] !== '.')) &&
			(i + 2 >= fragment.length || (!isIdentChar(fragment[i + 2]) && fragment[i + 2] !== '.'))
		) {
			return i
		}
		i++
	}
	return -1
}

/** Index of the top-level `from` word, or -1 (depth/mask aware). */
function findTopLevelFrom(fragment: string): number {
	const masked = maskStrings(fragment)
	let depthParen = 0
	let depthBracket = 0
	let depthBrace = 0
	let i = 0
	while (i < fragment.length) {
		// NUL placeholder spans (`\0i\0`) are opaque: skip them so a marker
		// never participates in a keyword match.
		if (fragment.charCodeAt(i) === 0) {
			const end = fragment.indexOf('\0', i + 1)
			i = end === -1 ? fragment.length : end + 1
			continue
		}
		if (masked[i] === ' ') {
			i++
			continue
		}
		const ch = masked[i]
		if (ch === '(') depthParen++
		else if (ch === ')') depthParen--
		else if (ch === '[') depthBracket++
		else if (ch === ']') depthBracket--
		else if (ch === '{') depthBrace++
		else if (ch === '}') depthBrace--
		if (depthParen !== 0 || depthBracket !== 0 || depthBrace !== 0) {
			i++
			continue
		}
		if (
			fragment.startsWith('from', i) &&
			(i === 0 || (!isIdentChar(fragment[i - 1]) && fragment[i - 1] !== '.')) &&
			(i + 4 >= fragment.length || (!isIdentChar(fragment[i + 4]) && fragment[i + 4] !== '.'))
		) {
			return i
		}
		i++
	}
	return -1
}

/** Index of the top-level `in` word, or -1 (depth/mask aware). Kept for head-parsing symmetry; used by future write-head variants. */
// biome-ignore lint/correctness/noUnusedVariables: reserved head-parsing helper for write-head variants.
function findTopLevelIn(fragment: string): number {
	const masked = maskStrings(fragment)
	let depthParen = 0
	let depthBracket = 0
	let depthBrace = 0
	for (let i = 0; i < fragment.length; i++) {
		if (masked[i] === ' ') continue
		const ch = masked[i]
		if (ch === '(') depthParen++
		else if (ch === ')') depthParen--
		else if (ch === '[') depthBracket++
		else if (ch === ']') depthBracket--
		else if (ch === '{') depthBrace++
		else if (ch === '}') depthBrace--
		if (depthParen !== 0 || depthBracket !== 0 || depthBrace !== 0) continue
		if (
			fragment.startsWith('in', i) &&
			(i === 0 || !isIdentChar(fragment[i - 1])) &&
			(i + 2 >= fragment.length || !isIdentChar(fragment[i + 2]))
		) {
			return i
		}
	}
	return -1
}

/** Parse the interleaved template body into 1-based indexed clauses. */
export function parseLqBody(body: string, _valuesLength: number): ParsedQuery {
	const boundaries = findBoundaries(body)
	const firstKind: string | undefined = boundaries[0]?.kind
	const firstAtZero: boolean = boundaries.length > 0 && boundaries[0].index === 0
	const isReadHead = firstKind === 'from' && firstAtZero
	const isWriteHead =
		firstAtZero && (firstKind === 'update' || firstKind === 'delete' || firstKind === 'insert')
	if (boundaries.length === 0 || (!isReadHead && !isWriteHead)) {
		throw new LqSyntaxError(
			1,
			'from',
			body,
			'a query must start with `from <var> in ${src}` (or a write with `update <var> in ${target}`, `delete <var> in ${target}`, `insert in ${target}`)'
		)
	}
	const clauses: ParsedClause[] = []
	for (let b = 0; b < boundaries.length; b++) {
		const start = boundaries[b].index
		const end = b + 1 < boundaries.length ? boundaries[b + 1].index : body.length
		const kind = boundaries[b].kind
		const fragStart = start + kind.length
		const raw = body.slice(fragStart, end)
		clauses.push({
			index: b + 1,
			kind,
			text: raw,
			span: { start, end },
			fragmentStart: fragStart,
			fragmentEnd: end,
		})
	}
	let maxPlaceholder = -1
	const markerRe = /\0(\d+)\0/g
	for (let m: RegExpExecArray | null = markerRe.exec(body); m !== null; m = markerRe.exec(body)) {
		maxPlaceholder = Math.max(maxPlaceholder, Number(m[1]))
	}
	return { clauses, maxPlaceholder }
}

/**
 * Length-preserving placeholder offset mapping.
 *
 * `markSourcePlaceholders` replaces each source-level `${...}` with a
 * shorter NUL marker, so marked-body offsets drift. This additive helper
 * records each marker's marked span plus the length of the original
 * interpolation it replaced. `markedToSource(markedOffset)` maps a
 * marked-body offset back to the original body using exact clause slices
 * (variable-length interpolations, repeated fragments, CRLF, and Unicode
 * included — UTF-16 offsets throughout).
 */
export interface MarkedSourceMap {
	/** Original source-level body (`${...}` intact). */
	source: string
	/** Marked body (NUL sentinels), the coordinate system inputs use. */
	marked: string
	/** Marked offset of the original body start (0 for in-memory bodies). */
	base: number
	/** Map a marked-body offset to the original source offset. */
	markedToSource(markedOffset: number): number
	/** Verify `marked.slice(start, end)` against the original slice. */
	originalSlice(start: number, end: number): string
}

/** Build a marked→source offset map for one source-level body. */
export function mapMarkedToSource(sourceBody: string): MarkedSourceMap {
	const NUL = String.fromCharCode(0)
	const spans: {
		markedStart: number
		markedEnd: number
		sourceStart: number
		sourceEnd: number
	}[] = []
	let marked = ''
	let i = 0
	let count = 0
	while (i < sourceBody.length) {
		if (sourceBody[i] === '$' && sourceBody[i + 1] === '{') {
			const sourceStart = i
			let depth = 1
			i += 2
			while (i < sourceBody.length && depth > 0) {
				if (sourceBody[i] === '{') depth++
				else if (sourceBody[i] === '}') depth--
				i++
			}
			const mark = `${NUL}${count}${NUL}`
			count++
			const markedStart = marked.length
			marked += mark
			spans.push({ markedStart, markedEnd: marked.length, sourceStart, sourceEnd: i })
			continue
		}
		marked += sourceBody[i]
		i++
	}
	const markedToSource = (markedOffset: number): number => {
		if (markedOffset <= 0) return 0
		if (markedOffset >= marked.length) return sourceBody.length
		// Walk placeholder spans: each marker's chars map to the START of
		// the original interpolation (exact original slice recovery uses
		// clause spans + source text, not marker expansion).
		let delta = 0
		for (const s of spans) {
			if (markedOffset < s.markedStart) return markedOffset + delta
			if (markedOffset < s.markedEnd) return s.sourceStart
			delta += s.sourceEnd - s.sourceStart - (s.markedEnd - s.markedStart)
		}
		return markedOffset + delta
	}
	return {
		source: sourceBody,
		marked,
		base: 0,
		markedToSource,
		originalSlice: (start: number, end: number): string =>
			sourceBody.slice(markedToSource(start), markedToSource(end)),
	}
}

/** Split one `orderby` clause into `(key, descending?)[]` (comma = top level). */
export function splitOrderbyKeys(fragment: string): { key: string; descending: boolean }[] {
	const masked = maskStrings(fragment)
	const parts: string[] = []
	let depthParen = 0
	let depthBracket = 0
	let depthBrace = 0
	let cur = ''
	for (let i = 0; i < fragment.length; i++) {
		if (masked[i] !== ' ') {
			const ch = masked[i]
			if (ch === '(') depthParen++
			else if (ch === ')') depthParen--
			else if (ch === '[') depthBracket++
			else if (ch === ']') depthBracket--
			else if (ch === '{') depthBrace++
			else if (ch === '}') depthBrace--
		}
		if (fragment[i] === ',' && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
			parts.push(cur)
			cur = ''
		} else {
			cur += fragment[i]
		}
	}
	parts.push(cur)
	return parts.map((p) => {
		const t = p.trim()
		const dm = t.match(/^(.*?)\s+descending\s*$/)
		if (dm) return { key: dm[1].trim(), descending: true }
		const am = t.match(/^(.*?)\s+ascending\s*$/)
		if (am) return { key: am[1].trim(), descending: false }
		return { key: t, descending: false }
	})
}

/** Split `join <var> in <src> on <ok> equals <ik> [into <g>]` at top level. */
export function splitJoinFragment(fragment: string): {
	rangeVar: string
	srcText: string
	outerKey: string
	innerKey: string
	intoVar: string | null
} | null {
	const masked = maskStrings(fragment)
	const scanWord = (word: string): number => {
		let dp = 0
		let db = 0
		let dbr = 0
		for (let i = 0; i < fragment.length; i++) {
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
				fragment.startsWith(word, i) &&
				(i === 0 || !isIdentChar(fragment[i - 1])) &&
				(i + word.length >= fragment.length || !isIdentChar(fragment[i + word.length]))
			) {
				return i
			}
		}
		return -1
	}
	const inAt = scanWord('in')
	if (inAt === -1) return null
	const head = fragment.slice(0, inAt).trim()
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(head)) return null
	const rest = fragment.slice(inAt + 2)
	const onAtRel = scanWordOn(rest)
	if (onAtRel === -1) return null
	const srcText = rest.slice(0, onAtRel).trim()
	const afterOn = rest.slice(onAtRel + 2)
	const eq = splitTopLevelEquals(afterOn)
	if (!eq) return null
	let innerKey = eq[1]
	let intoVar: string | null = null
	const intoSplit = splitTopLevelInto(innerKey)
	if (intoSplit) {
		innerKey = intoSplit[0]
		intoVar = intoSplit[1].trim()
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(intoVar)) return null
	}
	const outerKey = eq[0].trim()
	if (!outerKey || !innerKey.trim() || !srcText) return null
	return { rangeVar: head, srcText, outerKey, innerKey: innerKey.trim(), intoVar }
	function scanWordOn(text: string): number {
		const mm = maskStrings(text)
		let dp = 0
		let db = 0
		let dbr = 0
		for (let i = 0; i < text.length; i++) {
			if (mm[i] !== ' ') {
				const ch = mm[i]
				if (ch === '(') dp++
				else if (ch === ')') dp--
				else if (ch === '[') db++
				else if (ch === ']') db--
				else if (ch === '{') dbr++
				else if (ch === '}') dbr--
			}
			if (dp !== 0 || db !== 0 || dbr !== 0) continue
			if (
				text.startsWith('on', i) &&
				(i === 0 || !isIdentChar(text[i - 1])) &&
				(i + 2 >= text.length || !isIdentChar(text[i + 2]))
			) {
				return i
			}
		}
		return -1
	}
}

function splitTopLevelInto(text: string): [string, string] | null {
	const masked = maskStrings(text)
	let dp = 0
	let db = 0
	let dbr = 0
	for (let i = 0; i < text.length; i++) {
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
			text.startsWith('into', i) &&
			(i === 0 || !isIdentChar(text[i - 1])) &&
			(i + 4 >= text.length || !isIdentChar(text[i + 4]))
		) {
			return [text.slice(0, i), text.slice(i + 4)]
		}
	}
	return null
}

/** Split `group <elem> by <key> [into <g>]` at top level. */
export function splitGroupFragment(
	fragment: string
): { element: string; key: string; intoVar: string | null } | null {
	const masked = maskStrings(fragment)
	let dp = 0
	let db = 0
	let dbr = 0
	for (let i = 0; i < fragment.length; i++) {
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
			fragment.startsWith('by', i) &&
			(i === 0 || !isIdentChar(fragment[i - 1])) &&
			(i + 2 >= fragment.length || !isIdentChar(fragment[i + 2]))
		) {
			const element = fragment.slice(0, i).trim()
			let key = fragment.slice(i + 2).trim()
			let intoVar: string | null = null
			const sp = splitTopLevelInto(key)
			if (sp) {
				key = sp[0].trim()
				intoVar = sp[1].trim()
				if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(intoVar)) return null
			}
			if (!element || !key) return null
			return { element, key, intoVar }
		}
	}
	return null
}

/** Split `let <name> = <expr>` (name must be a bare identifier). */
export function splitLetFragment(fragment: string): { name: string; expr: string } | null {
	const m = fragment.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/)
	if (!m) return null
	return { name: m[1], expr: m[2].trim() }
}

/** Match `from <var> in <groupVar>.DefaultIfEmpty([default])` for left join. */
export function matchDefaultIfEmpty(
	fragment: string
): { rangeVar: string; groupVar: string; defaultText: string | null } | null {
	const m = fragment
		.trim()
		.match(
			/^([A-Za-z_][A-Za-z0-9_]*)\s+in\s+([A-Za-z_][A-Za-z0-9_]*)\.DefaultIfEmpty\(\s*(.*?)\s*\)$/s
		)
	if (!m) return null
	return { rangeVar: m[1], groupVar: m[2], defaultText: m[3] === '' ? null : m[3] }
}

/** True when the `from` source text is exactly one `${i}` placeholder. */
export function sourcePlaceholderIndex(srcText: string): number | null {
	const t = srcText.trim()
	const m = t.match(/^\0(\d+)\0$/)
	return m ? Number(m[1]) : null
}

/** All `${i}` placeholder indexes referenced inside a fragment. */
export function fragmentPlaceholders(fragment: string): number[] {
	const out: number[] = []
	const re = /\0(\d+)\0/g
	for (let m: RegExpExecArray | null = re.exec(fragment); m !== null; m = re.exec(fragment))
		out.push(Number(m[1]))
	return out
}

// ---------------------------------------------------------------------------
// Receiver shorthand projections (`u.{ id, name: ... }`)
// ---------------------------------------------------------------------------
// Recognized at the LQ select-projection boundary while user-visible aliases
// are still in scope: structural token boundaries for the receiver plus
// balanced braces, then the body parses under the ordinary object rules.
// Regex-based splitting could misread nested expressions, quoted text and
// placeholders, so the scanner below is string/placeholder aware.

/** Skip a `\0i\0` placeholder marker starting at `i`; returns the index after it. */
function skipNulMarker(src: string, i: number): number {
	let j = i + 1
	while (j < src.length && src[j] !== '\0') j++
	return Math.min(j + 1, src.length)
}

/** Skip a source-level `${...}` interpolation starting at `i` (balanced). */
function skipInterpolation(src: string, i: number): number {
	let depth = 0
	let j = i
	while (j < src.length) {
		if (src[j] === '$' && src[j + 1] === '{') {
			depth++
			j += 2
			continue
		}
		if (src[j] === '{') {
			depth++
			j++
			continue
		}
		if (src[j] === '}') {
			depth--
			j++
			if (depth === 0) break
			continue
		}
		j++
	}
	return j
}

/** Skip a quoted literal starting at `i` (escapes + backtick `${}` nests). */
function skipQuoted(src: string, i: number): number {
	const quote = src[i]
	let j = i + 1
	while (j < src.length) {
		const ch = src[j]
		if (quote === '`' && ch === '$' && src[j + 1] === '{') {
			j = skipInterpolation(src, j)
			continue
		}
		if (ch === '\\') {
			j += 2
			continue
		}
		j++
		if (ch === quote) break
	}
	return j
}

interface StructuralDepth {
	paren: number
	bracket: number
	brace: number
}

/**
 * Walk `src` from `start`, feeding structural characters AND opaque spans
 * (strings, NUL markers, `${...}` interpolations) to `cb` with the current
 * nesting depths. Depths update before `cb` runs, so a closing brace that
 * returns its level to zero reports zero. Return true from `cb` to stop.
 */
function eachSegment(
	src: string,
	start: number,
	// biome-ignore lint/suspicious/noConfusingVoidType: callbacks use bare `return` to continue and `return true` to stop; `void` expresses the optional return
	cb: (text: string, index: number, d: StructuralDepth, opaque: boolean) => boolean | void
): void {
	const d: StructuralDepth = { paren: 0, bracket: 0, brace: 0 }
	let i = start
	while (i < src.length) {
		const ch = src[i]
		if (ch === '\0') {
			const j = skipNulMarker(src, i)
			if (cb(src.slice(i, j), i, d, true) === true) return
			i = j
			continue
		}
		if (ch === '$' && src[i + 1] === '{') {
			const j = skipInterpolation(src, i)
			if (cb(src.slice(i, j), i, d, true) === true) return
			i = j
			continue
		}
		if (ch === '"' || ch === "'" || ch === '`') {
			const j = skipQuoted(src, i)
			if (cb(src.slice(i, j), i, d, true) === true) return
			i = j
			continue
		}
		if (ch === '(') d.paren++
		else if (ch === ')') d.paren--
		else if (ch === '[') d.bracket++
		else if (ch === ']') d.bracket--
		else if (ch === '{') d.brace++
		else if (ch === '}') d.brace--
		if (cb(ch, i, d, false) === true) return
		i++
	}
}

/**
 * Match a receiver-shorthand projection `receiver.{ ... }` structurally: a
 * leading identifier, a `.`, then balanced braces through the end of the
 * fragment (trailing whitespace only). Returns the receiver and the raw
 * body between the braces, or null when the fragment is not receiver form.
 */
export function matchReceiverProjection(
	fragment: string
): { receiver: string; body: string } | null {
	const head = fragment.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*\{/)
	if (head?.index !== 0) return null
	const openIdx = head[0].length - 1
	let closeIdx = -1
	let ok = true
	eachSegment(fragment, openIdx, (text, i, d, opaque) => {
		if (opaque) return
		if (d.paren < 0 || d.bracket < 0 || d.brace < 0) {
			ok = false
			return true
		}
		if (text === '}' && d.brace === 0) {
			closeIdx = i
			return true
		}
	})
	if (!ok || closeIdx === -1) return null
	if (!/^\s*$/.test(fragment.slice(closeIdx + 1))) return null
	return { receiver: head[1], body: fragment.slice(openIdx + 1, closeIdx) }
}

/** Split an object body (between the outer braces) on top-level commas. */
export function splitTopLevelEntries(body: string): string[] {
	const parts: string[] = []
	let cur = ''
	eachSegment(body, 0, (text, _i, d, opaque) => {
		if (!opaque && text === ',' && d.paren === 0 && d.bracket === 0 && d.brace === 0) {
			parts.push(cur)
			cur = ''
			return
		}
		cur += text
	})
	parts.push(cur)
	return parts
}

/** Index of the first top-level `:` in an entry, or -1 for bare entries. */
function findTopLevelColon(entry: string): number {
	let idx = -1
	eachSegment(entry, 0, (text, i, d, opaque) => {
		if (!opaque && text === ':' && d.paren === 0 && d.bracket === 0 && d.brace === 0) {
			idx = i
			return true
		}
	})
	return idx
}

const QUOTED_KEY = /^('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")$/

function stripKeyQuotes(key: string): string {
	if (key.length >= 2) {
		const first = key[0]
		const last = key[key.length - 1]
		if ((first === "'" && last === "'") || (first === '"' && last === '"')) return key.slice(1, -1)
	}
	return key
}

/**
 * Output name contributed by one top-level projection entry, or null when it
 * is not statically comparable (spreads, computed keys, malformed entries —
 * those stay the object parser's to diagnose). Alternate spellings of the
 * same key (`name`, `'name'`, `"name"`) normalize to one name.
 */
export function projectionOutputKey(entry: string): string | null {
	const t = entry.trim()
	if (t === '' || t.startsWith('...')) return null
	const colon = findTopLevelColon(t)
	const rawKey = (colon === -1 ? t : t.slice(0, colon)).trim()
	if (rawKey.startsWith('[')) return null
	if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawKey)) return rawKey
	if (QUOTED_KEY.test(rawKey)) return stripKeyQuotes(rawKey)
	return null
}

/**
 * Expand a receiver body to ordinary object entries: only top-level bare
 * entries expand (`key` → `key: receiver.key`); explicit entries stay
 * verbatim so key order and placeholder positions are preserved.
 */
export function expandReceiverBody(receiver: string, body: string): string {
	const entries = splitTopLevelEntries(body)
	const expanded = entries.map((e) => {
		const t = e.trim()
		if (t === '') {
			throw new Error(
				`expected a bare field name or 'key: value' in '${receiver}.{ ... }' (empty entry)`
			)
		}
		if (findTopLevelColon(t) !== -1) return t
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(t)) {
			throw new Error(
				`expected a bare field name or 'key: value' in '${receiver}.{ ... }' (bare fields copy '${receiver}.<field>'; quote or rename other keys explicitly): \`${t}\``
			)
		}
		return `${t}: ${receiver}.${t}`
	})
	return `{ ${expanded.filter((t) => t !== '').join(', ')} }`
}

/**
 * Normalize one select-projection fragment: receiver form expands to the
 * ordinary object form (receiver must be a visible range variable, checked
 * even when every field is explicit); anything else passes through
 * unchanged. Diagnostics point at the original select text.
 */
export function normalizeSelectFragment(
	fragment: string,
	visibleVars: ReadonlySet<string>,
	clauseIndex: number,
	kind: string,
	originalText: string
): string {
	const m = matchReceiverProjection(fragment)
	if (!m) return fragment
	if (!visibleVars.has(m.receiver)) {
		throw new LqSyntaxError(
			clauseIndex,
			kind,
			originalText,
			`lq: clause ${clauseIndex} (${kind}) unknown range variable '${m.receiver}' (visible: ${[...visibleVars].join(', ') || '(none)'}) — check the spelling (join/group/let/second-from/into introduce new range variables): \`${originalText.trim()}\``
		)
	}
	try {
		return expandReceiverBody(m.receiver, m.body)
	} catch (e) {
		throw new LqSyntaxError(
			clauseIndex,
			kind,
			originalText,
			`lq: clause ${clauseIndex} (${kind}) ${(e as Error).message}: \`${originalText.trim()}\``
		)
	}
}

/**
 * Reject duplicate output names in an object-form projection, using the same
 * check for ordinary and receiver-qualified (already expanded) forms,
 * including equivalent quoted keys. Non-object fragments pass through;
 * unbalanced fragments stay the object parser's to diagnose.
 */
export function assertNoDuplicateOutputKeys(
	objectFragment: string,
	clauseIndex: number,
	kind: string,
	originalText: string
): void {
	const t = objectFragment.trim()
	if (!t.startsWith('{')) return
	let closeIdx = -1
	let ok = true
	eachSegment(t, 0, (text, i, d, opaque) => {
		if (opaque) return
		if (d.paren < 0 || d.bracket < 0 || d.brace < 0) {
			ok = false
			return true
		}
		if (text === '}' && d.brace === 0) {
			closeIdx = i
			return true
		}
	})
	if (!ok || closeIdx === -1) return
	if (!/^\s*$/.test(t.slice(closeIdx + 1))) return
	const seen = new Set<string>()
	for (const entry of splitTopLevelEntries(t.slice(1, closeIdx))) {
		const key = projectionOutputKey(entry)
		if (key === null) continue
		if (seen.has(key)) {
			throw new LqSyntaxError(
				clauseIndex,
				kind,
				originalText,
				`lq: clause ${clauseIndex} (${kind}) duplicate output field '${key}' — rename one of them: \`${originalText.trim()}\``
			)
		}
		seen.add(key)
	}
}

/**
 * Receiver-shorthand provenance: locate a bare field inside the ORIGINAL
 * `receiver.{ ... }` body (not the expanded object), so diagnostics can
 * name the exact original token. Returns the fragment-relative span of the
 * occurrence, or null when the body is not receiver form.
 */
export function locateReceiverField(
	fragment: string,
	field: string,
	occurrence = 0
): FragmentTokenSpan | null {
	const m = matchReceiverProjection(fragment)
	if (!m) return null
	const idx = receiverBodyOffset(fragment, m.body)
	if (idx === -1) return null
	let seen = -1
	let from = 0
	while (from <= m.body.length) {
		const at = m.body.indexOf(field, from)
		if (at === -1) return null
		const before = m.body.slice(0, at)
		const after = m.body.slice(at + field.length)
		// Bare-field check: the identifier before the cursor must be a
		// segment start (empty or after a comma), and what follows must be
		// a separator or the closing brace. Values after `:` never match.
		const segStart = (before.split(',').pop() ?? '') + field
		const segClean = segStart.replace(/^[\s{]*([A-Za-z_][A-Za-z0-9_]*)\s*$/, '$1')
		const isBare =
			/^[\s{,]*[A-Za-z_][A-Za-z0-9_]*\s*$/.test(` ${segStart}`) &&
			segClean === field &&
			/^(\s*(,|\}|$))/.test(after) &&
			/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)
		if (isBare) {
			seen++
			if (seen === occurrence) return { start: idx + at, end: idx + at + field.length }
		}
		from = at + Math.max(1, field.length)
	}
	return null
}

/** Fragment-relative offset of the receiver body within `receiver.{ ... }`. */
function receiverBodyOffset(fragment: string, body: string): number {
	const open = fragment.indexOf('{')
	if (open === -1) return -1
	const at = fragment.indexOf(body, open)
	return at
}

/** Fragment-relative spans of the join-key pair captured during a write-head merge. */
export interface WriteHeadKeySpan {
	/** Which key: `on` (target) or `equals` (source). */
	kind: 'on' | 'equals'
	/** The key text as it appeared in the ORIGINAL head fragment. */
	text: string
}

/**
 * Describe the head-merge provenance of a write template: merged
 * `from … on … equals …` tails keep their ORIGINAL fragments so key
 * diagnostics can search the unmerged text instead of the merged line.
 * Returns null for single-target heads (no merge).
 */
export function writeHeadKeyProvenance(headFragment: string): WriteHeadKeySpan[] | null {
	const m = headFragment.match(/\bfrom\b([\s\S]*)$/)
	if (!m) return null
	const tail = m[1]
	const onAt = tail.search(/\bon\b/)
	const eqAt = tail.search(/\bequals\b/)
	if (onAt === -1 || eqAt === -1) return null
	// Keep the raw key neighborhoods (full tail search is the caller's).
	return [
		{ kind: 'on', text: tail.slice(onAt, eqAt) },
		{ kind: 'equals', text: tail.slice(eqAt) },
	]
}

export function isBareRangeRef(fragment: string, rangeVars: ReadonlySet<string>): boolean {
	return rangeVars.has(fragment.trim())
}

export { placeholderIndexAt }

/** Convert source-level `${...}` placeholders to NUL markers for validation. */
export function markSourcePlaceholders(body: string): { marked: string; count: number } {
	let out = ''
	let count = 0
	let i = 0
	while (i < body.length) {
		if (body[i] === '$' && body[i + 1] === '{') {
			let depth = 1
			i += 2
			while (i < body.length && depth > 0) {
				if (body[i] === '{') depth++
				else if (body[i] === '}') depth--
				i++
			}
			const NUL = String.fromCharCode(0)
			out += `${NUL}${count}${NUL}`
			count++
		} else {
			out += body[i]
			i++
		}
	}
	return { marked: out, count }
}

/**
 * Validate a source-level template body (with `${...}` placeholders) using
 * the SAME parser the runtime tag uses. Returns stub-validated diagnostics.
 * Shape errors come from `parseLqBody`; expression errors need values, so
 * this only guarantees shape parity — see `validateWithStubs` in
 * the plugin for full expression validation via `desugar`.
 */
export function validateSourceBody(body: string): void {
	const { marked, count } = markSourcePlaceholders(body)
	parseLqBody(marked, count)
}

/**
 * Split source-level `${...}` placeholders out of a template body,
 * preserving each placeholder's verbatim expression text for compile
 * emission. Handles quotes/escapes/brace depth and one level of nested
 * `${...}` inside template literals. (Limitation, shared with
 * `findLqTemplates`: a raw backtick inside a placeholder expression ends
 * the outer template scan early — query placeholders are value/table
 * references in practice.)
 */
export function splitPlaceholders(body: string): { marked: string; exprs: string[] } {
	let marked = ''
	const exprs: string[] = []
	const NUL = String.fromCharCode(0)
	let i = 0
	while (i < body.length) {
		if (body[i] === '$' && body[i + 1] === '{') {
			let j = i + 2
			let depth = 1
			let expr = ''
			let quote: '"' | "'" | '`' | null = null
			let tplInterp = 0
			while (j < body.length && depth > 0) {
				const ch = body[j]
				if (quote === '"' || quote === "'") {
					expr += ch
					if (ch === '\\') {
						expr += body[j + 1] ?? ''
						j += 2
						continue
					}
					if (ch === quote) quote = null
					j++
					continue
				}
				if (quote === '`') {
					if (ch === '\\') {
						expr += ch + (body[j + 1] ?? '')
						j += 2
						continue
					}
					if (ch === '`' && tplInterp === 0) {
						quote = null
						expr += ch
						j++
						continue
					}
					if (ch === '$' && body[j + 1] === '{') {
						tplInterp++
						depth++
						expr += `${ch}{`
						j += 2
						continue
					}
					if (ch === '}' && tplInterp > 0) {
						tplInterp--
						depth--
						expr += ch
						j++
						if (depth === 0) break
						continue
					}
					expr += ch
					j++
					continue
				}
				if (ch === '"' || ch === "'" || ch === '`') {
					quote = ch
					expr += ch
					j++
					continue
				}
				if (ch === '{') depth++
				if (ch === '}') {
					depth--
					if (depth === 0) {
						j++
						break
					}
				}
				expr += ch
				j++
			}
			marked += `${NUL}${exprs.length}${NUL}`
			exprs.push(expr)
			i = j
		} else {
			marked += body[i]
			i++
		}
	}
	return { marked, exprs }
}
