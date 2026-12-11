/**
 * Node-only build plugin for `lq` templates (`@linq.ts/lq/plugin`).
 *
 * Two modes over the SAME parser (`parser.ts`) as the runtime tag:
 *  - `validate-only` (default): scan for `` lq`...` `` templates, parse each,
 *    and fail the build with the same clause-index diagnostics the runtime
 *    tag throws;
 *  - `compile` (opt-in): emit the equivalent `from(...).where(...).select(...)`
 *    call sequence with sourcemaps for every language-valid template; anything
 *    else throws a verbose build error (never kept as-is: invalid shapes
 *    report the shared validation diagnostic).
 *
 * Never imported by the runtime entry (`index.ts`) — enforced by the
 * import-boundary test.
 *
 * Build-time validation executes templates against stub values through the
 * SAME dispatch as the runtime tag, so the plugin installs every memory
 * feature in its own process (idempotent, node-only — never bundled into
 * application output). Application output carries only the static bare
 * imports the `compile` transform injects per template.
 */
import '@linq.ts/core/mem'
import type { MemFeatureId } from '@linq.ts/core'
import { type AExecutor, type AStore, ATable, MemStore } from '@linq.ts/core'
import {
	type AnalyzeOptions,
	analyzeStructure,
	analyzeWriteStructure,
	collectEmitFeatures,
	desugar,
	emitMethodCalls,
	emitWriteCall,
	explainReadFallback,
	validateWriteTemplate,
} from './desugar'
import {
	mapMarkedToSource,
	markedRangeForError,
	markSourcePlaceholders,
	parseLqBody,
	parseLqBody as parseLqBodyForRanges,
	splitPlaceholders,
} from './parser'

export { explainReadFallback } from './desugar'
export type {
	ClauseSpan,
	FragmentTokenSpan,
	LqSourceLocation,
	MarkedSourceMap,
	ParsedClause,
	ParsedQuery,
	WriteHeadKeySpan,
} from './parser'
export {
	expandReceiverBody,
	findTopLevelOn,
	locateReceiverField,
	locateTokenInFragment,
	mapMarkedToSource,
	markedRangeForError,
	markSourcePlaceholders,
	matchReceiverProjection,
	mergeInsertSourceFrom,
	mergeWriteSourceFrom,
	parseLqBody,
	projectionOutputKey,
	sourcePlaceholderIndex,
	splitFromFragment,
	splitInsertHeadFragment,
	splitTopLevelEntries,
	splitUpdateDeleteHeadFragment,
	splitWriteTargetFragment,
	writeHeadKeyProvenance,
} from './parser'

export interface LqPluginOptions {
	mode?: 'validate-only' | 'compile'
	tag?: string
	/** Emit flavor: `'async'` (default) targets `constructLqEmitWrite` +
	 * bare-`__from` with `@linq.ts/lq/emit` + `@linq.ts/core` imports;
	 * `'sync'` targets `constructLqEmitWriteSync` + bare-`__from` with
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
	/**
	 * Sync memory features required by this template's lowering (empty for
	 * base-only reads). Unioned + deduped by the plugin into static bare
	 * `import '@linq.ts/core/mem-*'` statements for `flavor: 'sync'` only.
	 */
	features: MemFeatureId[]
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
	// Exclude host-language literals and comments before matching tag openers.
	// Keep offsets intact: a quoted example must never consume the next query.
	const excluded: { start: number; end: number }[] = []
	for (let i = 0; i < source.length; i++) {
		const start = i
		const quote = source[i]
		if (quote === "'" || quote === '"' || quote === '`') {
			for (i++; i < source.length; i++) {
				if (source[i] === '\\') i++
				else if (source[i] === quote) break
			}
			excluded.push({ start, end: i + 1 })
		} else if (source[i] === '/' && source[i + 1] === '/') {
			while (i < source.length && source[i] !== '\n') i++
			excluded.push({ start, end: i })
		} else if (source[i] === '/' && source[i + 1] === '*') {
			i = source.indexOf('*/', i + 2)
			if (i === -1) i = source.length
			else i++
			excluded.push({ start, end: i + 1 })
		}
	}
	let excludedIndex = 0
	for (let m: RegExpExecArray | null = re.exec(source); m !== null; m = re.exec(source)) {
		while (excludedIndex < excluded.length && excluded[excludedIndex].end <= m.index)
			excludedIndex++
		if (excluded[excludedIndex]?.start <= m.index) continue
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

/** Validate templates and keep editor ranges for each failure.
 *
 * Range contract (additive, messages unchanged):
 * - token/expression range when the error names the offending token;
 * - otherwise the offending clause's fragment range;
 * - template bounds only when no clause can be located.
 */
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
			const err = e as { clauseIndex?: number; clauseKind?: string; message?: string }
			const bodyStart = t.start + source.slice(t.start, t.end).indexOf(String.fromCharCode(96)) + 1
			const map = mapMarkedToSource(t.body)
			let range: { start: number; end: number } | null = null
			try {
				const parsed = parseLqBodyForRanges(map.marked, 0)
				if (typeof err.clauseIndex === 'number' || typeof err.clauseKind === 'string') {
					range = markedRangeForError(map.marked, parsed.clauses, {
						clauseIndex: err.clauseIndex ?? -1,
						clauseKind: err.clauseKind ?? '',
						fragment: '',
						message: (err as Error).message ?? String(e),
					})
				}
			} catch {
				range = null
			}
			if (range) {
				const start = bodyStart + map.markedToSource(range.start)
				const end = bodyStart + map.markedToSource(range.end)
				out.push({
					start,
					end: Math.max(end, start + 1),
					message: `${id}: ${(e as Error).message}`,
				})
			} else {
				out.push({ start: t.start, end: t.end, message: `${id}: ${(e as Error).message}` })
			}
		}
	}
	return out
}

/**
 * Compile one template body to its method-call chain (reads) or direct-verb
 * write call (writes). Anything `analyzeStructure` / `analyzeWriteStructure`
 * rejects throws a verbose build error — compile mode never keeps the `lq`
 * tag as-is: valid-but-uncompilable shapes report WHY they don't compile
 * (opt-in flag, restructuring hint), invalid shapes report the runtime-
 * identical validation diagnostic. `validate-only` mode (and the runtime
 * tag itself) is unaffected.
 *
 * Write emission uses the parser-free `lq/emit` helpers: every referenced
 * placeholder expression (target, insertion source, AND value placeholders
 * in where/select fragments) is spliced verbatim and evaluated once at
 * construction (like the runtime tag), while guards run at execution.
 */
export function compileBody(body: string, options: AnalyzeOptions = {}): string {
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
		} catch (e) {
			throw new Error(`lq: cannot compile write template: ${(e as Error).message}`)
		}
		return emitWriteCall(writeAnalysis, exprs, options)
	}
	const analysis = analyzeStructure(marked, exprs.length, options)
	if (!analysis) throwReadFallback(body, exprs.length, options)
	// `analyzeStructureInner` already validated every emitted expression
	// against the shared language surface (it mirrors the `desugar` checks
	// with marker-masked parse probes). Re-running `desugar` with synthetic
	// stub values here would be a second, stub-dependent acceptance gate —
	// and `desugar(...).run()` executes the plan, so dropping it also keeps
	// build validation from evaluating placeholder expressions. Emission
	// consumes the validated plan directly.
	return emitMethodCalls(analysis, marked, exprs, options)
}

/** Throw the shared validation diagnostic (analysis now accepts every valid shape). */
function throwReadFallback(body: string, valuesLength: number, options: AnalyzeOptions): never {
	const { marked, count } = markSourcePlaceholders(body)
	try {
		validateBody(body)
	} catch (e) {
		throw new Error(`lq: cannot compile template: ${(e as Error).message}`)
	}
	void marked
	void count
	// Unreachable for language-valid templates: analysis accepts every valid
	// shape, so reaching here means validation and analysis disagree — an
	// internal compiler defect, never a supported fallback class.
	throw new Error(
		`lq: cannot compile template (${explainReadFallback(marked, valuesLength, options) ?? 'analysis rejected a validated template — this is a compiler bug'}). ` +
			`Report it; do not work around it with a runtime tag.`
	)
}

/** Compile every language-valid template in `source`. Write emissions
 * reference the `lq/emit` helpers, so the transform splices that import.
 * Invalid templates are skipped (validation already failed the build);
 * valid-but-uncompilable templates throw the verbose compile diagnostic.
 *
 * Each entry carries the sync memory features its lowering requires
 * (`features`; empty for base-only reads). The plugin injects those as
 * static bare imports for `flavor: 'sync'` only — async compilation never
 * gains memory imports (provider-neutral by design).
 */
export function compileSource(
	source: string,
	id: string,
	tag = 'lq',
	options: AnalyzeOptions = {}
): LqCompiledTemplate[] {
	const out: LqCompiledTemplate[] = []
	for (const t of findLqTemplates(source, tag)) {
		// Validate THIS template only (whole-file errors may belong to a
		// sibling): invalid → skip (its diagnostic already fails the build
		// via validateSource); valid-but-uncompilable → compileBody throws
		// the verbose reason.
		const BT = String.fromCharCode(96)
		const single = `${tag}${BT}${t.body}${BT}`
		if (validateSource(single, id, tag).length > 0) continue
		const chain = compileBody(t.body, options)
		out.push({
			start: t.start,
			end: t.end,
			code: chain,
			map: { version: 3, sources: [id], mappings: '' },
			write: isWriteTemplate(t.body),
			features: featuresOfTemplate(t.body),
		})
	}
	return out
}

/**
 * Whether a template body is a write template (operation-first head).
 * Re-parses the marked head — the same discriminator the compiler uses —
 * not a keyword scan of the generated code.
 */
function isWriteTemplate(body: string): boolean {
	const { marked } = markSourcePlaceholders(body)
	const head = parseLqBody(marked, 0).clauses[0]
	return (
		head !== undefined &&
		(head.kind === 'update' || head.kind === 'delete' || head.kind === 'insert')
	)
}

/**
 * Required sync memory features for one template, derived from its lowered
 * operations (not generated strings, not keywords): read ops via
 * `analyzeStructure().features`, write kinds via
 * `analyzeWriteStructure().features`. Returns `[]` for anything outside the
 * supported slice (should not happen post-validation — compileBody would
 * have thrown — but an empty union is the safe fallback).
 */
function featuresOfTemplate(body: string): MemFeatureId[] {
	const { marked, count } = markSourcePlaceholders(body)
	const writeAnalysis = analyzeWriteStructure(marked, count)
	if (writeAnalysis) return [...writeAnalysis.features]
	const analysis = analyzeStructure(marked, count)
	if (analysis) return [...analysis.features]
	return collectEmitFeatures([])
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
				const readModule = sync ? '@linq.ts/lq/emit-read-sync' : '@linq.ts/lq/emit-read'
				// One namespace import per output shape: reads reference `__emit.from`
				// via the CUD-free `emit-read*` modules; writes reference `__emit.*`
				// via the full `emit*` modules (which also re-export flavor `from`).
				// Probe the *transformed* result for existing imports (not the
				// pre-transform source: the old template text is gone).
				const readOnly = !compiled.some((c) => c.write)
				const wantModule = readOnly ? readModule : emitModule
				if (/__lqEmit|__emit\./.test(result) && !/__lqEmit/.test(result)) {
					const anchor = result.match(/^\s*import[^\n]*\n/)
					const stmt = `import * as __lqEmit from '${wantModule}';\nconst __emit = __lqEmit;\n`
					result = anchor
						? result.slice(0, anchor[0].length) + stmt + result.slice(anchor[0].length)
						: stmt + result
				}
				if (sync) {
					// Feature imports: union required features across all
					// templates in this file, deduplicated in first-use order,
					// skipping bare imports the application already wrote.
					// Static bare imports (`import '@linq...'` with no
					// bindings) keep tree-shaking + side-effect retention.
					// Async never injects (provider-neutral); neither flavor
					// auto-imports the full `mem` umbrella.
					const union: MemFeatureId[] = []
					for (const c of compiled) {
						for (const feature of c.features) {
							if (!union.includes(feature)) union.push(feature)
						}
					}
					const missing = union.filter(
						(feature) => !hasBareImport(result, `@linq.ts/core/${feature}`)
					)
					if (missing.length > 0) {
						const stmts = missing.map((f) => `import '@linq.ts/core/${f}';\n`).join('')
						const anchor = result.match(/^\s*import[^\n]*\n/)
						result = anchor
							? result.slice(0, anchor[0].length) + stmts + result.slice(anchor[0].length)
							: stmts + result
					}
				}
				return { code: result, map: compiled[0].map }
			}
			return null
		},
	}
}

const NL2 = String.fromCharCode(10)

/**
 * Whether `source` already carries a bare side-effect import of `specifier`
 * (`import 'specifier'` with no bindings, any quote style). Detects the
 * existing-import case so injection never duplicates an application-written
 * import; bound imports (`import x from '...'`) do not count.
 */
function hasBareImport(source: string, specifier: string): boolean {
	const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	return new RegExp(`^\\s*import\\s*['"]${escaped}['"]`, 'm').test(source)
}

export default lqPlugin
