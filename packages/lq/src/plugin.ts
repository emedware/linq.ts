/**
 * Node-only build plugin for `lq` templates (`@linq.ts/lq/plugin`).
 *
 * Two modes over the SAME parser (`parser.ts`) as the runtime tag:
 *  - `validate-only` (default): scan for `` lq`...` `` templates, parse each,
 *    and fail the build with the same clause-index diagnostics the runtime
 *    tag throws;
 *  - `compile` (opt-in): emit the equivalent `from(...).where(...).select(...)`
 *    call sequence with sourcemaps; templates that are not statically
 *    analyzable fall back to the runtime tag unchanged (never diverge).
 *
 * Never imported by the runtime entry (`index.ts`) — enforced by the
 * import-boundary test.
 */
import { type AExecutor, type AStore, ATable, MemStore } from '@linq.ts/core'
import {
	type AnalyzeOptions,
	analyzeStructure,
	analyzeWriteStructure,
	desugar,
	emitMethodCalls,
	emitWriteCall,
	type LqAnalysis,
	validateWriteTemplate,
} from './desugar'
import { markSourcePlaceholders, parseLqBody, splitPlaceholders } from './parser'

export type { ParsedClause, ParsedQuery } from './parser'
export {
	expandReceiverBody,
	findTopLevelOn,
	markSourcePlaceholders,
	matchReceiverProjection,
	mergeInsertSourceFrom,
	mergeWriteSourceFrom,
	parseLqBody,
	sourcePlaceholderIndex,
	splitFromFragment,
	splitInsertHeadFragment,
	splitTopLevelEntries,
	splitUpdateDeleteHeadFragment,
	splitWriteTargetFragment,
} from './parser'

export interface LqPluginOptions {
	mode?: 'validate-only' | 'compile'
	tag?: string
	/** Compile-mode roots that execute lambdas natively (closures OK).
	 * When set, value placeholders in expression position compile; Knex
	 * ({ default }) keeps the strict gate — its lambdas lower through
	 * `parsePredicate`, which rejects free identifiers, so those templates
	 * stay on the runtime tag (values inline as `?` bindings).
	 * Accepts `'mem'` (also used for `@linq.ts/core/sync` closure roots).
	 */
	allowValuePlaceholders?: AnalyzeOptions['allowValuePlaceholders']
	/** Emit flavor: `'async'` (default) targets `constructLqEmitWrite` +
	 * bare-`from` with `@linq.ts/lq/emit` + `@linq.ts/core` imports;
	 * `'sync'` targets `constructLqEmitWriteSync` + `__from` with
	 * `@linq.ts/lq/emit-sync` + `@linq.ts/core/sync` imports, so sync
	 * bundles never retain the async write class.
	 */
	flavor?: AnalyzeOptions['flavor']
}

export interface LqCompiledTemplate {
	start: number
	end: number
	code: string
	map: { version: 3; sources: string[]; mappings: string }
	/** True when the emission is a parser-free `lq/emit` write call (needs the helper import). */
	write: boolean
}

export interface LqTemplateDiagnostic {
	start: number
	end: number
	message: string
}

function escapeTag(tag: string): string {
	return tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Matches `<tag>`, `<tag> `, and `<tag><...>` (generic call, e.g. `lq<Row>`)
// before the template backtick — but never inside a word, member access, or
// comment. Without the boundary guard, prose like "a `lq` command" or
// "`@linq.ts/lq` runtime import" matches `lq` + backtick and the "template"
// scan swallows real code up to the next backtick (misleading diagnostics).
// Allowed opener shapes: start-of-file, or a preceding char that cannot
// continue an identifier/member/comment token.
function templateOpenRe(tag: string): RegExp {
	const bt = String.fromCharCode(96)
	return new RegExp(
		`(?<![A-Za-z0-9_$.@/\`*-])${escapeTag(tag)}(?=\\s*(?:<[^${bt}]*>)?\\s*${bt})`,
		'g'
	)
}

function skipGenerics(source: string, i: number): number {
	// `i` is at or before the backtick; skip whitespace, then one balanced
	// `<...>` group if present. Returns the index of the backtick or -1.
	let j = i
	while (j < source.length && /\s/.test(source[j])) j++
	if (source[j] !== '<') return source[j] === '`' ? j : -1
	let depth = 0
	for (let k = j; k < source.length; k++) {
		const ch = source[k]
		if (ch === '`') return -1 // generics never contain a backtick
		if (ch === '<') depth++
		else if (ch === '>') {
			depth--
			if (depth === 0) {
				let m = k + 1
				while (m < source.length && /\s/.test(source[m])) m++
				return source[m] === '`' ? m : -1
			}
		}
	}
	return -1
}

export function findLqTemplates(
	source: string,
	tag = 'lq'
): { start: number; end: number; body: string }[] {
	const t = tag.length > 0 ? tag : 'lq'
	const out: { start: number; end: number; body: string }[] = []
	const re = templateOpenRe(t)
	for (let m: RegExpExecArray | null = re.exec(source); m !== null; m = re.exec(source)) {
		const open = skipGenerics(source, m.index + m[0].length)
		if (open === -1) {
			re.lastIndex = m.index + m[0].length
			continue
		}
		let i = open + 1
		let body = ''
		let closed = -1
		while (i < source.length) {
			const ch = source[i]
			if (ch === '\\') {
				body += ch + (source[i + 1] ?? '')
				i += 2
				continue
			}
			if (ch === '`') {
				closed = i
				break
			}
			body += ch
			i++
		}
		if (closed === -1) break
		out.push({ start: m.index, end: closed + 1, body })
		re.lastIndex = closed + 1
	}
	return out
}

/**
 * Validate one template body with the SAME desugar path as the runtime.
 *
 * Write templates (`update`/`delete`/`insert` heads) validate through the
 * shared write path with stub values: source positions carry stub arrays
 * while the target and insertion source carry stub objects with a fake
 * write-target binding, so structural/expression diagnostics match the
 * runtime tag. Dynamic source-kind checks stay runtime-authoritative
 * (`constructLqWrite` re-validates kinds at construction).
 */
function validateBody(body: string): void {
	// NOTE: validation MUST use `markSourcePlaceholders` (sentinel markers
	// `\0N\0`), not `splitPlaceholders` (`\0{i}\0` with braces): clause
	// splitting skips NUL spans, so only the sentinel form keeps
	// `from s in ${src}` inside one `from` clause. The brace form splits the
	// head at the wrong place and mis-reports the error (e.g. scalar-select
	// writes surface the generic "must start with …" head error).
	const { marked, count } = markSourcePlaceholders(body)
	const parsed = parseLqBody(marked, count)
	const head = parsed.clauses[0]
	if (head && (head.kind === 'update' || head.kind === 'delete' || head.kind === 'insert')) {
		validateWriteBody(marked, count)
		return
	}
	const markerRe = /\0(\d+)\0/g
	const sourceIdx = new Set<number>()
	for (const clause of parsed.clauses) {
		if ((clause.kind === 'from' && clause.index === 1) || clause.kind === 'join') {
			markerRe.lastIndex = 0
			const m = markerRe.exec(clause.text)
			if (m) sourceIdx.add(Number(m[1]))
		}
	}
	// Left-join reuses the same inner source as its join: also stubbed.
	const analysis = analyzeStructure(marked, count)
	if (analysis) {
		sourceIdx.add(analysis.sourceIndex)
		for (const op of analysis.ops) {
			if (op.type === 'join') sourceIdx.add(op.srcIndex)
			if (op.type === 'leftJoin') sourceIdx.add(op.innerSrc)
		}
	}
	const stubs: unknown[] = Array.from({ length: count }, (_, i) => (sourceIdx.has(i) ? [] : 0))
	desugar(marked, stubs).run()
}

/** Stub table so validation mirrors runtime checks without executing. */
class StubTable extends ATable<object, unknown> {
	readonly handle = {}
	readonly owner: AExecutor<unknown>
	constructor(private readonly stubStore: unknown) {
		super()
		this.owner = stubStore as AExecutor<unknown>
	}
	get store(): AStore<unknown> {
		return this.stubStore as AStore<unknown>
	}
	protected queryable(): never {
		throw new Error('stub')
	}
}
function stubWriteTarget(): unknown {
	return new StubTable(MemStore.instance)
}

/** Check a write template body end-to-end (shape + expression validation).
 * Throws the SAME diagnostic the runtime tag throws (never the generic
 * "must start with …" head error): `analyzeWriteStructure` returning null
 * means the shape itself is invalid, so run full validation with numeric
 * stubs to surface the real clause-level cause.
 */
function throwWriteDiagnostic(marked: string, count: number): never {
	const stubs: unknown[] = Array.from({ length: count }, () => 0)
	validateWriteTemplate(marked, stubs)
	throw new Error('unreachable: validateWriteTemplate must throw for invalid writes')
}

function validateWriteBody(marked: string, count: number): void {
	const analysis = analyzeWriteStructure(marked, count)
	if (!analysis) {
		// Shape itself is invalid (e.g. scalar `select e`): surface the real
		// clause-level diagnostic, not the generic head error.
		throwWriteDiagnostic(marked, count)
		return
	}
	const stubs: unknown[] = Array.from({ length: count }, () => 0)
	stubs[analysis.targetIndex] = stubWriteTarget()
	if (analysis.sourceIndex >= 0) stubs[analysis.sourceIndex] = []
	validateWriteTemplate(marked, stubs)
}

export function validateSource(source: string, id: string, tag = 'lq'): string[] {
	const errors: string[] = []
	for (const t of findLqTemplates(source, tag)) {
		try {
			validateBody(t.body)
		} catch (e) {
			errors.push(`${id}: ${(e as Error).message}`)
		}
	}
	return errors
}

/** Validate templates and keep template ranges for editor/TS Server mapping. */
export function validateSourceWithRanges(
	source: string,
	id: string,
	tag = 'lq'
): LqTemplateDiagnostic[] {
	const out: LqTemplateDiagnostic[] = []
	for (const t of findLqTemplates(source, tag)) {
		try {
			validateBody(t.body)
		} catch (e) {
			out.push({ start: t.start, end: t.end, message: `${id}: ${(e as Error).message}` })
		}
	}
	return out
}

/**
 * Compile one template body to its method-call chain (reads) or direct-verb
 * write call (writes), or null when it is not statically analyzable (falls
 * back to the runtime tag). Shares the `analyzeStructure` /
 * `analyzeWriteStructure` gates with validation, so anything that compiles
 * also validates and vice versa.
 *
 * Write emission uses the parser-free `lq/emit` helpers: every referenced
 * placeholder expression (target, insertion source, AND value placeholders
 * in where/select fragments) is spliced verbatim and evaluated once at
 * construction (like the runtime tag), while guards run at execution.
 * Unsupported emission shapes (non-primitive value checks, dynamic-source
 * failures) fall back to the runtime tag.
 */
export function compileBody(body: string, options: AnalyzeOptions = {}): string | null {
	// NOTE: structural analysis needs the sentinel-marked form
	// (`markSourcePlaceholders`), NOT `splitPlaceholders`' brace form — see
	// `validateBody`'s note. `emit*` splices the verbatim `exprs`, so only
	// the analysis input differs.
	const { exprs } = splitPlaceholders(body)
	const { marked } = markSourcePlaceholders(body)
	const writeAnalysis = analyzeWriteStructure(marked, exprs.length)
	if (writeAnalysis) {
		try {
			// Emitted write must construct exactly as the runtime tag does.
			const stubs: unknown[] = Array.from({ length: exprs.length }, () => 0)
			stubs[writeAnalysis.targetIndex] = stubWriteTarget()
			if (writeAnalysis.sourceIndex >= 0) stubs[writeAnalysis.sourceIndex] = []
			validateWriteTemplate(marked, stubs)
		} catch {
			return null
		}
		return emitWriteCall(writeAnalysis, exprs, options)
	}
	const analysis = analyzeStructure(marked, exprs.length, options)
	if (!analysis) return null
	try {
		// Emitted lambdas must parse exactly as the runtime tag parses them.
		desugar(marked, analysisPlaceholders(analysis, exprs.length)).run()
	} catch {
		return null
	}
	return emitMethodCalls(analysis, marked, exprs, options)
}

function analysisPlaceholders(analysis: LqAnalysis, count: number): unknown[] {
	const srcs = new Set<number>([analysis.sourceIndex])
	for (const op of analysis.ops) {
		if (op.type === 'join') srcs.add(op.srcIndex)
		if (op.type === 'leftJoin') srcs.add(op.innerSrc)
	}
	return Array.from({ length: count }, (_, i) => (srcs.has(i) ? [] : 0))
}

/** Compile every statically analyzable template in `source`. Write emissions
 * reference the `lq/emit` helpers, so the transform splices that import. */
export function compileSource(
	source: string,
	id: string,
	tag = 'lq',
	options: AnalyzeOptions = {}
): LqCompiledTemplate[] {
	const out: LqCompiledTemplate[] = []
	for (const t of findLqTemplates(source, tag)) {
		const chain = compileBody(t.body, options)
		if (chain === null) continue
		const { marked } = markSourcePlaceholders(t.body)
		const head = parseLqBody(marked, 0).clauses[0]
		const write =
			head !== undefined &&
			(head.kind === 'update' || head.kind === 'delete' || head.kind === 'insert')
		out.push({
			start: t.start,
			end: t.end,
			code: chain,
			map: { version: 3, sources: [id], mappings: '' },
			write,
		})
	}
	return out
}

/** Minimal unplugin-compatible factory (works with vite/rollup/webpack/esbuild). */
export function lqPlugin(options: LqPluginOptions = {}): {
	name: string
	transform: (code: string, id: string) => unknown
} {
	const mode = options.mode ?? 'validate-only'
	const tag = options.tag ?? 'lq'
	return {
		name: 'unplugin-lq',
		transform(code: string, id: string) {
			if (!code.includes(tag)) return null
			const errors = validateSource(code, id, tag)
			if (errors.length > 0) {
				throw new Error(errors.join(NL2))
			}
			if (mode === 'compile') {
				const flavor = options.flavor ?? 'async'
				const compiled = compileSource(code, id, tag, {
					allowValuePlaceholders: options.allowValuePlaceholders,
					flavor,
				})
				if (compiled.length === 0) return null
				let result = code
				for (let k = compiled.length - 1; k >= 0; k--) {
					const c = compiled[k]
					result = result.slice(0, c.start) + c.code + result.slice(c.end)
				}
				const sync = flavor === 'sync'
				const emitModule = sync ? '@linq.ts/lq/emit-sync' : '@linq.ts/lq/emit'
				const fromModule = sync ? '@linq.ts/core/sync' : '@linq.ts/core'
				// Write emissions call the `lq/emit` helpers: splice a guarded
				// import so emitted files keep working without hand edits.
				// Probe the *transformed* result for an existing helper import
				// (not the pre-transform source: the old template text is gone).
				// Source-driven writes also need `from` (@linq.ts/core) to wrap
				// plain-iterable sources, and every write-target wrap passes
				// bare `__from` as the wrap fn; it is guarded the same way.
				if (compiled.some((c) => c.write) && !/__lqEmit/.test(result)) {
					const anchor = result.match(/^\s*import[^\n]*\n/)
					const stmt = `import * as __lqEmit from '${emitModule}';\nconst __emit = __lqEmit;\n`
					result = anchor
						? result.slice(0, anchor[0].length) + stmt + result.slice(anchor[0].length)
						: stmt + result
				}
				if (
					/__from[\s(,)]/.test(result) &&
					!/(?:import\s*\{[^}]*\bfrom\s+as\s+__from\b|import\s*\*\s*as\s+__from\b|(?:const|let|var)\s+__from\b|function\s+__from\b)/.test(
						result
					)
				) {
					const anchor = result.match(/^\s*import[^\n]*\n/)
					const stmt = `import { from as __from } from '${fromModule}';\n`
					result = anchor
						? result.slice(0, anchor[0].length) + stmt + result.slice(anchor[0].length)
						: stmt + result
				}
				return { code: result, map: compiled[0].map }
			}
			return null
		},
	}
}

const NL2 = String.fromCharCode(10)

export default lqPlugin
