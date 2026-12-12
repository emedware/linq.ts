/**
 * `@linq.ts/lq-editors` — editor-surplus language service (private, never on npm).
 *
 * TypeScript Server plugin first, LSP wrapper second. Distributed via editor
 * channels (VS Marketplace / OpenVSX / direct download, Marketplace id
 * `emedware.vscode-lq`), never installed by `npm install` of the library.
 *
 * Scope (decided in `lq-parity-finishing`, task 5.1): diagnostics parity.
 * The service locates `` lq`...` `` templates and reports diagnostics reusing
 * the runtime error strings verbatim. Member completion/hover for
 * single-`from` queries is the named follow-up (`lq-editor-completion`):
 * infer the element type of `in ${src}` from the TypeScript program and
 * propagate the range-variable type through `where`/`orderby`/`select`.
 * Never blocks builds: conservative `unknown` fallback.
 *
 * Diagnostics reuse the SAME validator as the build plugin (which runs the
 * SAME desugar path as the runtime tag), so strings are verbatim identical.
 *
 * Tag resolution order: tsconfig `compilerOptions.plugins` entry `tagName`
 * first, then VSCode `lq.tagName` forwarded via `onConfigurationChanged`,
 * defaulting to `"lq"`.
 */
import { findLqTemplates, validateSource, validateSourceWithRanges } from '@linq.ts/lq/plugin'
import { bindingAtOffset, enrichScopeGraph, scopeGraphBindings } from './analysis/enrich'
import { buildScopeGraph } from './analysis/scopes'
import { createTsAdapter } from './analysis/tsAdapter'
import { countPhase, LqEditorCaches } from './cache'
import {
	canonicalPropertyIdentity,
	collectBindings,
	collectReferences,
	collectScopedReferences,
} from './navigation'
import { buildProjectQueryIndex, collectPropertyRenameEdits } from './projectIndex'
import {
	analyzeTemplate,
	analyzeTemplateWithMembers,
	checkSingleFromTemplate,
	checkWriteTemplate,
	type ElementProps,
	type ElementResolver,
	findHoverTarget,
	findMemberContext,
	type RichTypeResolver,
} from './typecheck'

/** Test-injected phase counters (optimise-lq-langserv 1.2): default requests record nothing. */
export type { LqPerfCounters } from './cache'
export { createPerfCounters, setPerfCounters } from './cache'
export type { LqTemplateInfo } from './types'

function countLqPhase(
	phase:
		| 'discovery'
		| 'parsing'
		| 'astLookup'
		| 'memberEnum'
		| 'memberRender'
		| 'validation'
		| 'projectIndex'
): void {
	countPhase(phase)
}

export { findLqTemplates, validateSource, validateSourceWithRanges }

export const DEFAULT_LQ_TAG = 'lq'

export function diagnosticsFor(source: string, id: string, tag = DEFAULT_LQ_TAG): string[] {
	return validateSource(source, id, tag)
}

export interface LqTsServerPluginOptions {
	tagName?: string
}

/** One `compilerOptions.plugins` entry: open-ended, `tagName` is ours. */
export interface LqTsServerPluginEntry {
	name?: string
	tagName?: string
	[key: string]: unknown
}

/** Minimal TS QuickInfo response (duck-typed; we never import `typescript`). */
export interface LqQuickInfoLike {
	kind: string
	kindModifiers: string
	textSpan: { start: number; length: number }
	displayParts?: { text: string; kind: string }[]
	documentation?: { text: string; kind: string }[]
}

export interface LqCompletionEntryLike {
	name: string
	kind: string
	kindModifiers?: string
	sortText?: string
	replacementSpan?: { start: number; length: number }
	data?: unknown
}

export interface LqTsServerPluginInfo {
	languageService: {
		getSemanticDiagnostics?(fileName: string): readonly unknown[]
		getCodeFixesAtPosition?(
			fileName: string,
			start: number,
			end: number,
			errorCodes: readonly number[],
			...rest: unknown[]
		): readonly unknown[]
		getRenameInfo?(fileName: string, position: number, ...rest: unknown[]): unknown
		findRenameLocations?(
			fileName: string,
			position: number,
			...rest: unknown[]
		): readonly unknown[] | undefined
		getDefinitionAtPosition?(fileName: string, position: number): readonly unknown[] | undefined
		getDefinitionAndBoundSpan?(
			fileName: string,
			position: number
		): { definitions?: readonly unknown[]; textSpan: { start: number; length: number } } | undefined
		getQuickInfoAtPosition?(
			fileName: string,
			position: number,
			...rest: unknown[]
		): LqQuickInfoLike | undefined
		getCompletionsAtPosition?(
			fileName: string,
			position: number,
			options: unknown,
			...rest: unknown[]
		): { entries: LqCompletionEntryLike[] } | undefined
		getCompletionEntryDetails?(
			fileName: string,
			position: number,
			entryName: string,
			...rest: unknown[]
		): unknown
		[key: string]: unknown
	}
	languageServiceHost: {
		readFile?(fileName: string): string | undefined
		getScriptFileNames?(): readonly string[]
		getScriptSnapshot?(
			fileName: string
		): { getText(s: number, e: number): string; getLength(): number } | undefined
		[key: string]: unknown
	}
	config?: LqTsServerPluginOptions
	project?: {
		getCompilerOptions?(): { plugins?: LqTsServerPluginEntry[] }
		onConfigurationChanged?: (handler: (config: unknown) => void) => void
		getLanguageService?(...args: unknown[]):
			| {
					getProgram?(): TsProgramLike | undefined
			  }
			| undefined
		[key: string]: unknown
	}
}

/**
 * Structural subset of the TS compiler API used for element-type inference.
 * Duck-typed so tests inject fakes without depending on `typescript`.
 */
export interface TsTypeLike {
	flags?: number
	target?: unknown
	objectFlags?: number
	value?: unknown
	intrinsicName?: string
}

export interface TsSymbolLike {
	name: string
	flags?: number
	declarations?: readonly unknown[]
}

export interface TsDeclarationLike {
	getSourceFile?(): TsSourceFileLike | undefined
	getStart?(): number
	getEnd?(): number
	pos?: number
	end?: number
	parent?: unknown
}

export interface TsTypeCheckerLike {
	getTypeAtLocation?(node: unknown): TsTypeLike
	isArrayType?(t: TsTypeLike): boolean
	getElementTypeOfArrayType?(t: TsTypeLike): TsTypeLike | undefined
	getTypeArguments?(t: TsTypeLike): readonly TsTypeLike[]
	getPropertiesOfType?(t: TsTypeLike): readonly TsSymbolLike[]
	getPropertyOfType?(t: TsTypeLike, name: string): TsSymbolLike | undefined
	getTypeOfSymbol?(s: TsSymbolLike): TsTypeLike
	getTypeOfSymbolAtLocation?(s: TsSymbolLike, node: unknown): TsTypeLike
	getSymbolAtLocation?(node: unknown): TsSymbolLike | undefined
	getAliasedSymbol?(s: TsSymbolLike): TsSymbolLike | undefined
	getDeclaredTypeOfSymbol?(s: TsSymbolLike): TsTypeLike | undefined
	getResolvedSignature?(node: unknown): unknown
	typeToString?(t: TsTypeLike): string
	symbolToString?(s: TsSymbolLike): string
}

export interface TsSourceFileLike {
	fileName?: string
	text?: string
	getFullText?(): string
	getStart?(node?: unknown): number
}

export interface TsProgramLike {
	getSourceFile?(fileName: string): TsSourceFileLike | undefined
	getTypeChecker?(): TsTypeCheckerLike | undefined
	getRootFileNames?(): readonly string[]
	getResolvedModuleWithFailedLookupLocationsFromCache?(...args: unknown[]): unknown
}

export function resolveTag(
	tsconfigTag: string | undefined,
	configuredTag: string | undefined
): string {
	if (tsconfigTag && tsconfigTag.length > 0) return tsconfigTag
	if (configuredTag && configuredTag.length > 0) return configuredTag
	return DEFAULT_LQ_TAG
}

export function readTsconfigTag(project: LqTsServerPluginInfo['project']): string | undefined {
	try {
		const plugins = project?.getCompilerOptions?.()?.plugins
		if (Array.isArray(plugins)) {
			for (const p of plugins) {
				const tag = p?.tagName
				if (typeof tag === 'string' && tag.length > 0) return tag
			}
		}
	} catch {
		// Conservative fall-through.
	}
	return undefined
}

export function isTsFile(fileName: string): boolean {
	return /\.(m|c)?(ts|js)x?$/.test(fileName.toLowerCase())
}

export function offsetToPosition(source: string, offset: number): { line: number; offset: number } {
	let line = 0
	let lastLineStart = 0
	const end = Math.min(offset, source.length)
	for (let i = 0; i < end; i++) {
		if (source[i] === '\n') {
			line++
			lastLineStart = i + 1
		}
	}
	return { line, offset: offset - lastLineStart }
}

function readSourceText(info: LqTsServerPluginInfo, fileName: string): string | undefined {
	try {
		const snap = info.languageServiceHost.getScriptSnapshot?.(fileName)
		if (snap) return snap.getText(0, snap.getLength())
		return info.languageServiceHost.readFile?.(fileName)
	} catch {
		return undefined
	}
}

function readScriptVersion(info: LqTsServerPluginInfo, fileName: string): string | null {
	try {
		const host = info.languageServiceHost as { getScriptVersion?: (f: string) => string }
		const v = host.getScriptVersion?.(fileName)
		return typeof v === 'string' ? v : null
	} catch {
		return null
	}
}

export function create(
	info: LqTsServerPluginInfo,
	getConfiguration?: () => LqTsServerPluginOptions | undefined
): LqTsServerPluginInfo['languageService'] {
	const caches = new LqEditorCaches()
	let configuredTag: string | undefined = info.config?.tagName
	const tsconfigTag = readTsconfigTag(info.project)
	if (typeof info.project?.onConfigurationChanged === 'function') {
		try {
			info.project.onConfigurationChanged((config: unknown) => {
				if (config && typeof config === 'object') {
					const tag = (config as Record<string, unknown>).tagName
					if (typeof tag === 'string') configuredTag = tag
				}
			})
		} catch {
			// Hosts without forwarding keep the startup tag.
		}
	}
	const proxy = { ...info.languageService }
	const prior = info.languageService.getSemanticDiagnostics?.bind(info.languageService)
	proxy.getSemanticDiagnostics = (fileName: string): readonly unknown[] => {
		const prev = (prior?.(fileName) ?? []) as readonly unknown[]
		if (!isTsFile(fileName)) return prev
		const source = readSourceText(info, fileName)
		if (typeof source !== 'string' || source.length === 0) return prev
		const version = readScriptVersion(info, fileName)
		const freshTsconfig = readTsconfigTag(info.project) ?? tsconfigTag
		const tag = resolveTag(freshTsconfig, getConfiguration?.()?.tagName ?? configuredTag)
		// Syntax LRU (optimise-lq-langserv 3.1): reuse completed discovery +
		// syntax diagnostics for unchanged text/tag; per-template failures are
		// isolated so one malformed neighbor never poisons the entry.
		const cachedSyntax = caches.getSyntax(fileName, tag, source, version)
		let ranges: { start: number; end: number; message: string }[]
		let templateBounds: { start: number; end: number }[]
		if (cachedSyntax) {
			ranges = cachedSyntax.syntaxDiagnostics.map((d) => ({ ...d }))
			templateBounds = cachedSyntax.templates.map((t) => ({ ...t }))
		} else {
			countPhase('discovery')
			countPhase('parsing')
			countPhase('validation')
			try {
				ranges = validateSourceWithRanges(source, fileName, tag)
			} catch {
				return prev
			}
			try {
				const discovered = findLqTemplates(source, tag)
				void discovered.length
				templateBounds = discovered.map((t) => ({ start: t.start, end: t.end }))
				if (!caches.isOversize(source)) {
					caches.putSyntax(
						{
							fileName,
							tag,
							source,
							version,
							templates: templateBounds,
							syntaxDiagnostics: ranges.map((d) => ({ ...d })),
							bytes: source.length * 2,
						},
						version
					)
				}
			} catch {
				templateBounds = []
			}
		}
		// Placeholder-aware checking via the TS program (best
		// effort; the syntax-only ranges above always run). Failures are isolated per
		// template: one malformed template never suppresses a valid neighbor.
		// Each template gets its own resolver against the CURRENT snapshot/program
		// (no stale cross-request caches). Diagnostics carry real original spans.
		try {
			const program = info.project?.getLanguageService?.()?.getProgram?.()
			if (program) {
				// One request-local member memo per diagnostics request (2.2).
				const requestMembers = new Map<
					number,
					Map<string, { typeString: string; symbol?: TsSymbolLike }> | null
				>()
				for (const t of templateBounds.map((b) => ({ start: b.start, end: b.end }))) {
					try {
						const inner = source.slice(t.start, t.end)
						const openRel = inner.indexOf(String.fromCharCode(96))
						if (openRel === -1) continue
						const bodyStart = t.start + openRel + 1
						const body = source.slice(bodyStart, t.end - 1)
						const resolve = makeTemplateResolver(program, fileName, body, bodyStart, requestMembers)
						// Write templates bind their target / insertion-source
						// variables; read templates use the shared structured
						// analysis with the rich TS adapter (design §Shared
						// consumers). Legacy flat analysis SHALL NOT run
						// first for reads.
						const write = checkWriteTemplate(body, resolve)
						if (write !== null) {
							for (const d of write) {
								ranges.push({
									start: bodyStart + d.start,
									end: bodyStart + d.end,
									message: d.message,
								})
							}
							continue
						}
						const rich: RichTypeResolver = (i: number) => {
							try {
								return createTsAdapter(program as never, fileName, body, bodyStart).elementHandle(i)
							} catch {
								return null
							}
						}
						for (const d of checkSingleFromTemplate(body, resolve, rich)) {
							ranges.push({
								start: bodyStart + d.start,
								end: bodyStart + d.end,
								message: d.message,
							})
						}
					} catch {}
				}
			}
		} catch {
			// Program-backed checking never blocks the syntax diagnostics.
		}
		if (ranges.length === 0) return prev
		const mapped = ranges.map((r) => ({
			file: info.project?.getLanguageService?.()?.getProgram?.()?.getSourceFile?.(fileName),
			start: r.start,
			length: Math.max(1, r.end - r.start),
			category: 1,
			code: 60100,
			messageText: r.message,
			source: 'lq',
		}))
		return [...prev, ...mapped]
	}

	/** True when a body-relative offset is inside a `${...}` interpolation. */
	function inInterpolationBody(body: string, rel: number): boolean {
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
				if (rel >= start && rel < i) return true
			} else {
				i++
			}
		}
		return false
	}

	/** Locate the template + body offsets for an absolute position, or null. */
	function templateAt(
		source: string,
		posAbs: number,
		tag: string
	): { start: number; end: number; body: string; bodyStart: number } | null {
		for (const t of findLqTemplates(source, tag)) {
			const inner = source.slice(t.start, t.end)
			const openRel = inner.indexOf(String.fromCharCode(96))
			if (openRel === -1) continue
			const bodyStart = t.start + openRel + 1
			const bodyEnd = t.end - 1
			if (posAbs >= bodyStart && posAbs <= bodyEnd) {
				return { start: t.start, end: t.end, body: source.slice(bodyStart, bodyEnd), bodyStart }
			}
		}
		return null
	}

	/** Quoted-literal check at an absolute offset (shared with hover/completion). */
	function inQuotedAbs(source: string, posAbs: number): boolean {
		// Skip the template's own backticks: scan only the enclosing template body
		// (or the whole file when outside any template).
		let lo = 0
		for (const t of findLqTemplates(source, 'lq')) {
			if (posAbs >= t.start && posAbs <= t.end) {
				const inner = source.slice(t.start, t.end)
				const openRel = inner.indexOf(String.fromCharCode(96))
				if (openRel !== -1) lo = t.start + openRel + 1
				break
			}
		}
		// Also honor the configured tag at call sites: callers pass the resolved
		// tag's template; the default-tag scan above only sets the lower bound.
		let quote: string | null = null
		let i = lo
		while (i < source.length && i < posAbs) {
			const ch = source[i]
			if (quote === null) {
				if (ch === '"' || ch === "'") quote = ch
			} else if (ch === '\\') {
				i++
			} else if (ch === quote) {
				quote = null
			}
			i++
		}
		if (quote !== null) return true
		const at = source[posAbs]
		return at === '"' || at === "'"
	}

	/**
	 * Type text for a resolved row/member binding: checker-rendered when the
	 * real TS program is available, display-string fallback otherwise.
	 */
	function bindingTypeText(
		bound: { props: import('./typecheck').ElementProps; typeString: string },
		member: string | null,
		rangeVar: string
	): string {
		if (member === null) {
			// Row hover `u: User`: prefer a checker-rendered element text derived
			// from `typeString` when the program exposes it; else the display string.
			return rowDisplayType(bound.typeString, rangeVar)
		}
		return bound.props.get(member) ?? 'unknown'
	}

	function rowDisplayType(typeString: string, rangeVar: string): string {
		const inner = typeString.match(/^element\[(.*)\]$/)?.[1] ?? ''
		if (inner === '' || inner === 'unknown') return `element[${rangeVar}]`
		return inner
	}

	// --- Type hover (3.1): proxy getQuickInfoAtPosition with native binding. ---
	const priorQuick = info.languageService.getQuickInfoAtPosition?.bind(info.languageService)
	proxy.getQuickInfoAtPosition = (
		fileName: string,
		position: number,
		...rest: unknown[]
	): LqQuickInfoLike | undefined => {
		try {
			if (isTsFile(fileName)) {
				const source = readSourceText(info, fileName)
				if (typeof source === 'string' && source.length > 0) {
					const freshTsconfig = readTsconfigTag(info.project) ?? tsconfigTag
					const tag = resolveTag(freshTsconfig, getConfiguration?.()?.tagName ?? configuredTag)
					const tpl = templateAt(source, position, tag)
					if (tpl && !inQuotedAbs(source, position)) {
						const bodyRel = position - tpl.bodyStart
						// Native TS owns interpolation expressions.
						const inInterp = inInterpolationBody(tpl.body, bodyRel)
						if (!inInterp) {
							try {
								const program = info.project?.getLanguageService?.()?.getProgram?.()
								if (program) {
									const resolve = makeTemplateResolver(program, fileName, tpl.body, tpl.bodyStart)
									// Structured-first reads: the shared rich
									// adapter supplies structured types (nested
									// paths included). Writes keep legacy.
									const rich: RichTypeResolver = (i: number) => {
										try {
											return createTsAdapter(
												program as never,
												fileName,
												tpl.body,
												tpl.bodyStart
											).elementHandle(i)
										} catch {
											return null
										}
									}
									const tgt = findHoverTarget(tpl.body, bodyRel, resolve, rich)
									if (tgt) {
										const bound = tgt.analysis.resolveVar(tgt.rangeVar)
										const disp = bound
											? bindingTypeText(
													bound,
													tgt.kind === 'member' ? tgt.member : null,
													tgt.rangeVar
												)
											: 'unknown'
										const fullPath = (tgt as { fullPath?: string[] }).fullPath
										const pathLabel =
											tgt.kind === 'member'
												? fullPath && fullPath.length > 0
													? `${tgt.rangeVar}.${fullPath.join('.')}`
													: `${tgt.rangeVar}.${tgt.member}`
												: tgt.rangeVar
										const typeText = (tgt as { hoverType?: string }).hoverType ?? disp
										const label = `${pathLabel}: ${typeText}`
										return {
											kind: 'var',
											kindModifiers: '',
											textSpan: {
												start: tpl.bodyStart + tgt.start,
												length: Math.max(1, tgt.end - tgt.start),
											},
											displayParts: [{ text: label, kind: 'text' }],
										}
									}
								}
							} catch {
								// Fall through to native hover.
							}
						}
					}
				}
			}
		} catch {
			// Fall through to native.
		}
		return priorQuick?.(fileName, position, ...rest) as LqQuickInfoLike | undefined
	}
	// --- Member completion (4.2): proxy completion hooks with native delegation. ---
	const priorComplete = info.languageService.getCompletionsAtPosition?.bind(info.languageService)
	const priorDetails = (
		info.languageService as { getCompletionEntryDetails?: (...a: unknown[]) => unknown }
	).getCompletionEntryDetails?.bind(info.languageService)
	proxy.getCompletionsAtPosition = (
		fileName: string,
		position: number,
		options: unknown,
		...rest: unknown[]
	): { entries: LqCompletionEntryLike[] } | undefined => {
		try {
			if (isTsFile(fileName)) {
				const source = readSourceText(info, fileName)
				if (typeof source === 'string' && source.length > 0) {
					const freshTsconfig = readTsconfigTag(info.project) ?? tsconfigTag
					const tag = resolveTag(freshTsconfig, getConfiguration?.()?.tagName ?? configuredTag)
					const tpl = templateAt(source, position, tag)
					if (tpl && !inQuotedAbs(source, position)) {
						const bodyRel = position - tpl.bodyStart
						if (!inInterpolationBody(tpl.body, bodyRel)) {
							try {
								const program = info.project?.getLanguageService?.()?.getProgram?.()
								if (program) {
									const resolve = makeTemplateResolver(program, fileName, tpl.body, tpl.bodyStart)
									const rich: RichTypeResolver = (i: number) => {
										try {
											return createTsAdapter(
												program as never,
												fileName,
												tpl.body,
												tpl.bodyStart
											).elementHandle(i)
										} catch {
											return null
										}
									}
									const ctx = findMemberContext(tpl.body, bodyRel, resolve, rich)
									if (ctx) {
										const names = (ctx as { structuredNames?: string[] }).structuredNames ?? null
										if (names) {
											const entries: LqCompletionEntryLike[] = names
												.filter((m) => m.startsWith(ctx.partial))
												.map((m) => ({
													name: m,
													kind: 'property',
													kindModifiers: '',
													sortText: '0',
													replacementSpan: {
														start: tpl.bodyStart + ctx.replacementStart,
														length: Math.max(0, ctx.replacementEnd - ctx.replacementStart),
													},
												}))
											return { entries }
										}
										const bound = ctx.analysis.resolveVar(ctx.rangeVar)
										if (bound) {
											const entries: LqCompletionEntryLike[] = [...bound.props.keys()]
												.filter((m) => m.startsWith(ctx.partial))
												.map((m) => ({
													name: m,
													kind: 'property',
													kindModifiers: '',
													sortText: '0',
													replacementSpan: {
														start: tpl.bodyStart + ctx.replacementStart,
														length: Math.max(0, ctx.replacementEnd - ctx.replacementStart),
													},
												}))
											return { entries }
										}
									}
								}
							} catch {
								// Fall through to native completion.
							}
						}
					}
				}
			}
		} catch {
			// Fall through to native.
		}
		return priorComplete?.(fileName, position, options, ...rest) as
			| { entries: LqCompletionEntryLike[] }
			| undefined
	}
	proxy.getCompletionEntryDetails = (
		fileName: string,
		position: number,
		entryName: string,
		...rest: unknown[]
	): unknown => {
		try {
			if (isTsFile(fileName) && typeof entryName === 'string') {
				const source = readSourceText(info, fileName)
				if (typeof source === 'string' && source.length > 0) {
					const freshTsconfig = readTsconfigTag(info.project) ?? tsconfigTag
					const tag = resolveTag(freshTsconfig, getConfiguration?.()?.tagName ?? configuredTag)
					const tpl = templateAt(source, position, tag)
					if (tpl && !inQuotedAbs(source, position)) {
						const bodyRel = position - tpl.bodyStart
						if (!inInterpolationBody(tpl.body, bodyRel)) {
							try {
								const program = info.project?.getLanguageService?.()?.getProgram?.()
								if (program) {
									const resolve = makeTemplateResolver(program, fileName, tpl.body, tpl.bodyStart)
									const rich: RichTypeResolver = (i: number) => {
										try {
											return createTsAdapter(
												program as never,
												fileName,
												tpl.body,
												tpl.bodyStart
											).elementHandle(i)
										} catch {
											return null
										}
									}
									const ctx = findMemberContext(tpl.body, bodyRel, resolve, rich)
									if (ctx) {
										const bound = ctx.analysis.resolveVar(ctx.rangeVar)
										const typeText = bound?.props.get(entryName)
										if (typeText !== undefined) {
											return {
												name: entryName,
												kind: 'property',
												kindModifiers: '',
												displayParts: [
													{ text: `${ctx.rangeVar}.${entryName}: ${typeText}`, kind: 'text' },
												],
											}
										}
									}
								}
							} catch {
								// Fall through to native details.
							}
						}
					}
				}
			}
		} catch {
			// Fall through to native.
		}
		return (priorDetails as ((...a: unknown[]) => unknown) | undefined)?.(
			fileName,
			position,
			entryName,
			...rest
		)
	}
	// --- Definition navigation (2.1): local bindings + property declarations. ---
	const priorDef = info.languageService.getDefinitionAtPosition?.bind(info.languageService)
	const priorDefBound = info.languageService.getDefinitionAndBoundSpan?.bind(info.languageService)
	const resolveLqDefinition = (
		fileName: string,
		position: number
	): {
		definitions: { fileName: string; textSpan: { start: number; length: number } }[]
		textSpan: { start: number; length: number }
	} | null => {
		if (!isTsFile(fileName)) return null
		const source = readSourceText(info, fileName)
		if (typeof source !== 'string' || source.length === 0) return null
		const freshTsconfig = readTsconfigTag(info.project) ?? tsconfigTag
		const tag = resolveTag(freshTsconfig, getConfiguration?.()?.tagName ?? configuredTag)
		const tpl = templateAt(source, position, tag)
		if (!tpl || inQuotedAbs(source, position)) return null
		const bodyRel = position - tpl.bodyStart
		if (inInterpolationBody(tpl.body, bodyRel)) return null
		const program = info.project?.getLanguageService?.()?.getProgram?.()
		if (!program) return null
		try {
			const members = makeMemberResolver(program, fileName, tpl.body, tpl.bodyStart)
			const resolve: ElementResolver = (i: number) => {
				const r = members(i)
				if (!r) return null
				const out = new Map<string, string>()
				for (const [k, v] of r) out.set(k, v.typeString)
				return out
			}
			const rich: RichTypeResolver = (i: number) => {
				try {
					return createTsAdapter(program as never, fileName, tpl.body, tpl.bodyStart).elementHandle(
						i
					)
				} catch {
					return null
				}
			}
			const tgt = findHoverTarget(tpl.body, bodyRel, resolve, rich)
			if (!tgt) return null
			if (tgt.kind === 'var') {
				// Clause-local identity (3.3): reused names across a continuation
				// reset resolve to the continuation declaration nearest-before the
				// use, never the earlier binding. The scope graph is the
				// identity source; the legacy binding list is only a fallback.
				try {
					const richFn: (i: number) => import('./analysis/types').LqTypeHandle | null = (
						i: number
					) => {
						try {
							return createTsAdapter(
								program as never,
								fileName,
								tpl.body,
								tpl.bodyStart
							).elementHandle(i)
						} catch {
							return null
						}
					}
					const graph = buildScopeGraph(tpl.body, richFn)
					if (graph) {
						try {
							enrichScopeGraph(graph)
						} catch {
							/* raw graph stands */
						}
						const scoped = bindingAtOffset(graph, bodyRel, tgt.rangeVar)
						if (scoped) {
							const start = tpl.bodyStart + scoped.declStart
							return {
								definitions: [
									{
										fileName,
										textSpan: {
											start,
											length: Math.max(1, scoped.declEnd - scoped.declStart),
										},
									},
								],
								textSpan: {
									start: tpl.bodyStart + tgt.start,
									length: Math.max(1, tgt.end - tgt.start),
								},
							}
						}
					}
				} catch {
					/* legacy fallback below */
				}
				const found = collectBindings(tgt.analysis).find((x) => x.name === tgt.rangeVar)
				const decl = found?.declaration
				if (!decl) return null
				const start = tpl.bodyStart + decl.start
				return {
					definitions: [
						{ fileName, textSpan: { start, length: Math.max(1, decl.end - decl.start) } },
					],
					textSpan: { start: tpl.bodyStart + tgt.start, length: Math.max(1, tgt.end - tgt.start) },
				}
			}
			const checker = program.getTypeChecker?.()
			const identity = propertyIdentityFor(
				checker,
				members,
				tgt.analysis,
				tgt.rangeVar,
				tgt.member ?? ''
			)
			if (!identity || identity.ambiguous || identity.declarations.length === 0) return null
			const decls = identity.declarations.map((d) => ({
				fileName: d.fileName || fileName,
				textSpan: { start: Math.max(0, d.start), length: Math.max(1, d.end - d.start) },
			}))
			if (decls.length === 0) return null
			return {
				definitions: decls,
				textSpan: { start: tpl.bodyStart + tgt.start, length: Math.max(1, tgt.end - tgt.start) },
			}
		} catch {
			return null
		}
	}
	proxy.getDefinitionAtPosition = (fileName: string, position: number) => {
		try {
			const hit = resolveLqDefinition(fileName, position)
			if (hit) return hit.definitions as readonly unknown[]
		} catch {
			/* fall through to native */
		}
		return (priorDef?.(fileName, position) ?? undefined) as readonly unknown[] | undefined
	}
	proxy.getDefinitionAndBoundSpan = (fileName: string, position: number) => {
		try {
			const hit = resolveLqDefinition(fileName, position)
			if (hit) return hit
		} catch {
			/* fall through to native */
		}
		return priorDefBound?.(fileName, position) as
			| { definitions?: readonly unknown[]; textSpan: { start: number; length: number } }
			| undefined
	}
	// --- Spelling quick fixes (3.1/3.2): LQ actions + preserved native fixes. ---
	const priorFixes = info.languageService.getCodeFixesAtPosition?.bind(info.languageService)
	proxy.getCodeFixesAtPosition = (
		fileName: string,
		start: number,
		end: number,
		errorCodes: readonly number[],
		...rest: unknown[]
	) => {
		let native: readonly unknown[] = []
		try {
			native = (priorFixes?.(fileName, start, end, errorCodes, ...rest) ?? []) as readonly unknown[]
		} catch {
			native = []
		}
		try {
			if (!isTsFile(fileName)) return native
			const source = readSourceText(info, fileName)
			if (typeof source !== 'string' || source.length === 0) return native
			const freshTsconfig = readTsconfigTag(info.project) ?? tsconfigTag
			const tag = resolveTag(freshTsconfig, getConfiguration?.()?.tagName ?? configuredTag)
			const tpl = templateAt(source, start, tag)
			if (!tpl || inQuotedAbs(source, start)) return native
			const program = info.project?.getLanguageService?.()?.getProgram?.()
			if (!program) return native
			const diags = (proxy.getSemanticDiagnostics?.(fileName) ?? []) as {
				start?: number
				length?: number
				code?: number
				messageText?: string
				file?: unknown
			}[]
			const match = diags.find((d) => {
				if (d?.code !== 60100 || typeof d?.messageText !== 'string') return false
				if (typeof d?.start !== 'number' || typeof d?.length !== 'number') return false
				if (typeof d?.messageText !== 'string' || !d.messageText.startsWith('lq:')) return false
				// Same diagnostic span as the requested fix range.
				return d.start === start && d.length === Math.max(1, end - start)
			})
			if (!match?.messageText) return native
			const { kind, reference } = classifyLqDiagnostic(match.messageText)
			if (kind !== 'unknown-member' && kind !== 'unknown-variable') return native
			if (!reference) return native
			const actions = spellingFixesFor(program, fileName, tpl.body, tpl.bodyStart, reference, start)
			if (!actions) return native
			return [...actions, ...native]
		} catch {
			return native
		}
	}
	// --- Query-local rename (4.1/4.2): bindings only, shorthand-preserving. ---
	const priorRenameInfo = info.languageService.getRenameInfo?.bind(info.languageService)
	const priorFindRename = info.languageService.findRenameLocations?.bind(info.languageService)
	const resolveLocalRename = (
		fileName: string,
		position: number
	):
		| {
				info: {
					canRename: true
					displayName: string
					fullDisplayName: string
					kind: string
					kindModifiers: string
					triggerSpan: { start: number; length: number }
				}
				locations: {
					fileName: string
					textSpan: { start: number; length: number }
					prefixText?: string
					suffixText?: string
				}[]
		  }
		| { refuse: string }
		| null => {
		if (!isTsFile(fileName)) return null
		const source = readSourceText(info, fileName)
		if (typeof source !== 'string' || source.length === 0) return null
		const freshTsconfig = readTsconfigTag(info.project) ?? tsconfigTag
		const tag = resolveTag(freshTsconfig, getConfiguration?.()?.tagName ?? configuredTag)
		const tpl = templateAt(source, position, tag)
		if (!tpl || inQuotedAbs(source, position)) return null
		const bodyRel = position - tpl.bodyStart
		if (inInterpolationBody(tpl.body, bodyRel)) return null
		const program = info.project?.getLanguageService?.()?.getProgram?.()
		if (!program) return null
		try {
			const members = makeMemberResolver(program, fileName, tpl.body, tpl.bodyStart)
			const resolve: ElementResolver = (i: number) => {
				const r = members(i)
				if (!r) return null
				const out = new Map<string, string>()
				for (const [k, v] of r) out.set(k, v.typeString)
				return out
			}
			const analysis = analyzeTemplate(tpl.body, resolve)
			if (!analysis) return null
			// Clause-local rename (scope-graph identities): the scope graph
			// carries declaration-span ids, so reused names across `into`
			// continuations resolve to the declaration active at the cursor.
			// `collectScopedReferences` rekeys var-use ids through that graph;
			// the legacy fallback below keeps single-scope behavior.
			let graph: ReturnType<typeof buildScopeGraph> = null
			try {
				const richFn = (i: number) => {
					try {
						return createTsAdapter(
							program as never,
							fileName,
							tpl.body,
							tpl.bodyStart
						).elementHandle(i)
					} catch {
						return null
					}
				}
				graph = buildScopeGraph(tpl.body, richFn)
				if (graph) {
					try {
						enrichScopeGraph(graph)
					} catch {
						/* raw graph stands */
					}
				}
			} catch {
				graph = null
			}
			const scopedBindings = graph
				? scopeGraphBindings(graph).map((b) => ({
						id: b.id,
						name: b.name,
						kind: 'read' as const,
						declaration: { start: b.declStart, end: b.declEnd, clauseIndex: b.clauseIndex },
					}))
				: collectBindings(analysis)
			const refs = collectScopedReferences(analysis, graph ? { bindings: graph.bindings } : null, {
				bindings: scopedBindings,
			})
			// Resolve the binding active at the cursor: a var-use belongs to
			// the latest declaration at/before its span; a declaration hit
			// resolves by position (continuation resets give reused names
			// distinct declaration spans, so no var-use filtering games).
			// Find the binding under the cursor. A cursor on a member PROPERTY
			// token belongs to property rename, not local binding rename:
			// decline here so the property bridge takes over. (Member BASES
			// are var-uses and stay local.)
			const memberHit = refs.find(
				(r) =>
					bodyRel >= r.start &&
					bodyRel < r.end &&
					(r.role === 'direct-member' || r.role === 'receiver-shorthand')
			)
			if (memberHit) return null
			const hit = refs.find((r) => bodyRel >= r.start && bodyRel < r.end && r.role === 'var-use')
			const cursorDecl = !hit
				? scopedBindings.find((b) => {
						const d = b as unknown as {
							declStart?: number
							declEnd?: number
							declaration?: { start: number; end: number }
						}
						const s = d.declaration?.start ?? d.declStart
						const e = d.declaration?.end ?? d.declEnd
						return typeof s === 'number' && typeof e === 'number' && bodyRel >= s && bodyRel < e
					})
				: null
			// Cursor on the declaration token itself reports that binding;
			// otherwise the var-use hit owns the scope. Legacy
			// `collectBindings` shapes have no declStart; fall back to the
			// declaration-span lookup above (null when unavailable).
			const activeBinding = (() => {
				if (hit) return scopedBindings.find((b) => b.id === hit.bindingId) ?? null
				if (cursorDecl) return cursorDecl
				return null
			})()
			const binding = activeBinding
			if (!binding) return null
			// Scope isolation: for reused names only refs owned by the active
			// binding id rename; the other declaration and its uses stay put.
			// Ambiguous/unsupported: decline with a reason (unsupported scopes
			// already return null analysis; unknown sources degrade above).
			const boundRefs = refs.filter(
				(r) =>
					r.bindingId === binding.id &&
					(r.role === 'var-use' || r.role === 'direct-member' || r.role === 'receiver-shorthand')
			)
			if (boundRefs.length === 0 && !binding.declaration)
				return { refuse: `Cannot rename '${binding.name}': no bound references in this template.` }
			const locations: {
				fileName: string
				textSpan: { start: number; length: number }
				prefixText?: string
				suffixText?: string
			}[] = []
			const seen = new Set<string>()
			const add = (
				startAbs: number,
				len: number,
				prefixText?: string,
				suffixText?: string
			): void => {
				const k = `${startAbs}:${len}:${prefixText ?? ''}:${suffixText ?? ''}`
				if (seen.has(k)) return
				seen.add(k)
				locations.push({
					fileName,
					textSpan: { start: startAbs, length: len },
					...(prefixText !== undefined ? { prefixText } : {}),
					...(suffixText !== undefined ? { suffixText } : {}),
				})
			}
			if (binding.declaration)
				add(
					tpl.bodyStart + binding.declaration.start,
					Math.max(1, binding.declaration.end - binding.declaration.start)
				)
			for (const r of boundRefs) {
				if (r.role === 'var-use') {
					// Member bases are var-uses and ARE renamed. direct-member spans
					// cover the property itself: property rename owns those.
					add(tpl.bodyStart + r.start, Math.max(1, r.end - r.start))
				} else if (r.role === 'receiver-shorthand') {
					// `u.{ name }` expands to `u.{ name: <new> }`: keep the output
					// key via prefixText/suffixText when the client supports it.
					add(
						tpl.bodyStart + r.start,
						Math.max(1, r.end - r.start),
						`${r.outputKey ?? r.member}: `,
						undefined
					)
				}
			}
			const trigger = binding.declaration
				? {
						start: tpl.bodyStart + binding.declaration.start,
						length: Math.max(1, binding.declaration.end - binding.declaration.start),
					}
				: { start: tpl.bodyStart + (boundRefs[0]?.start ?? bodyRel), length: 1 }
			return {
				info: {
					canRename: true as const,
					displayName: binding.name,
					fullDisplayName: binding.name,
					kind: 'variable',
					kindModifiers: '',
					triggerSpan: trigger,
				},
				locations,
			}
		} catch {
			return null
		}
	}
	proxy.getRenameInfo = (fileName: string, position: number, ...rest: unknown[]) => {
		try {
			const hit = resolveLocalRename(fileName, position)
			if (hit && 'info' in hit) return hit.info
			if (hit && 'refuse' in hit)
				return { canRename: false as const, localizedErrorMessage: hit.refuse }
			// Property position inside LQ (not a local binding)? Preflight the
			// bidirectional property rename and surface decline reasons.
			const prop = preflightPropertyRename(fileName, position)
			if (prop && 'refuse' in prop)
				return { canRename: false as const, localizedErrorMessage: prop.refuse }
			if (prop && 'info' in prop) return prop.info
		} catch {
			/* fall through to native */
		}
		try {
			const native = (priorRenameInfo as ((...a: unknown[]) => unknown) | undefined)?.(
				fileName,
				position,
				...rest
			)
			// TypeScript-initiated property rename: preflight matching LQ
			// references so the locations step can augment safely.
			try {
				if (
					native &&
					typeof native === 'object' &&
					(native as { canRename?: unknown }).canRename === true
				) {
					const prop = preflightPropertyRename(fileName, position)
					if (prop && 'refuse' in prop)
						return { canRename: false as const, localizedErrorMessage: prop.refuse }
				}
			} catch {
				/* preflight is advisory; keep the native answer */
			}
			return native
		} catch {
			return undefined
		}
	}

	proxy.findRenameLocations = (fileName: string, position: number, ...rest: unknown[]) => {
		try {
			const hit = resolveLocalRename(fileName, position)
			if (hit && 'info' in hit) return hit.locations as readonly unknown[]
			if (hit && 'refuse' in hit) return undefined
		} catch {
			/* fall through to native */
		}
		// Property rename bridge (both origins): compute LQ edits and merge
		// with native locations. Never calls proxy methods recursively:
		// only the captured originals are invoked.
		try {
			const bridged = resolvePropertyRename(fileName, position, rest)
			if (bridged) return bridged as readonly unknown[]
		} catch {
			/* fall through to native */
		}
		try {
			return (
				priorFindRename as ((...a: unknown[]) => readonly unknown[] | undefined) | undefined
			)?.(fileName, position, ...rest)
		} catch {
			return undefined
		}
	}
	// --- Bidirectional property rename (5.1-5.4): index + bridge, no recursion. ---
	const propertyContext = (): {
		program: TsProgramLike
		checker: TsTypeCheckerLike
		tag: string
	} | null => {
		try {
			const program = info.project?.getLanguageService?.()?.getProgram?.()
			const checker = program?.getTypeChecker?.()
			if (!program || !checker) return null
			const freshTsconfig = readTsconfigTag(info.project) ?? tsconfigTag
			const tag = resolveTag(freshTsconfig, getConfiguration?.()?.tagName ?? configuredTag)
			return { program, checker, tag }
		} catch {
			return null
		}
	}
	const memberResolverFor = (
		program: TsProgramLike,
		fileName: string,
		body: string,
		bodyStartAbs: number
	):
		| ((i: number) => ReadonlyMap<string, { typeString: string; symbol?: unknown }> | null)
		| null => {
		try {
			const members = makeMemberResolver(program, fileName, body, bodyStartAbs)
			return (i: number) =>
				members(i) as ReadonlyMap<string, { typeString: string; symbol?: unknown }> | null
		} catch {
			return null
		}
	}
	/** Canonical identity at an LQ member position (null when unresolvable). */
	const canonicalAtLqPosition = (
		fileName: string,
		position: number
	):
		| { canonicalKey: string; displayName: string; triggerSpan: { start: number; length: number } }
		| { refuse: string }
		| null => {
		const ctx = propertyContext()
		if (!ctx) return null
		if (!isTsFile(fileName)) return null
		const source = readSourceText(info, fileName)
		if (typeof source !== 'string' || source.length === 0) return null
		const tpl = templateAt(source, position, ctx.tag)
		if (tpl && !inQuotedAbs(source, position)) {
			const bodyRel = position - tpl.bodyStart
			if (!inInterpolationBody(tpl.body, bodyRel)) {
				try {
					const members = makeMemberResolver(ctx.program, fileName, tpl.body, tpl.bodyStart)
					const resolve: ElementResolver = (i: number) => {
						const r = members(i)
						if (!r) return null
						const out = new Map<string, string>()
						for (const [k, v] of r) out.set(k, v.typeString)
						return out
					}
					const tgt = findHoverTarget(tpl.body, bodyRel, resolve)
					// Receiver shorthand positions (`u.{ age }`) are not hover
					// targets; fall back to the reference record at the cursor.
					const isMemberTarget = tgt?.kind === 'member'
					const analysisForRefs = !isMemberTarget
						? analyzeTemplateWithMembers(tpl.body, (i) => members(i) as never)
						: null
					const shorthand =
						analysisForRefs && !isMemberTarget
							? collectReferences(analysisForRefs.analysis).find(
									(r) =>
										(r.role === 'receiver-shorthand' || r.role === 'direct-member') &&
										bodyRel >= r.start &&
										bodyRel < r.end
								)
							: null
					const memberName = tgt && tgt.kind === 'member' ? tgt.member : shorthand?.member
					const memberRangeVar = tgt && tgt.kind === 'member' ? tgt.rangeVar : shorthand?.rangeVar
					const memberStart = tgt && tgt.kind === 'member' ? tgt.start : (shorthand?.start ?? 0)
					const memberEnd = tgt && tgt.kind === 'member' ? tgt.end : (shorthand?.end ?? 0)
					if (memberName && memberRangeVar) {
						const analysis =
							(tgt && tgt.kind === 'member'
								? analyzeTemplateWithMembers(tpl.body, (i) => members(i) as never)
								: analysisForRefs) ?? analysisForRefs
						if (!analysis)
							return {
								refuse: `Cannot rename '${memberName}': the query is outside supported scopes.`,
							}
						const binding = analysis.bindings.find((b) => b.name === memberRangeVar)
						if (!binding) return null
						const entry = binding.members.get(memberName)
						if (!entry)
							return { refuse: `Cannot rename '${memberName}': the property type is unknown.` }
						const id = canonicalPropertyIdentity(
							{ name: memberName, typeString: entry.typeString, symbol: entry.symbol as never },
							ctx.checker as never,
							fileName
						)
						if (id.ambiguous)
							return {
								refuse: `Cannot rename '${memberName}': the property resolves to several declarations.`,
							}
						if (id.declarations.length === 0)
							return { refuse: `Cannot rename '${memberName}': no property declaration found.` }
						return {
							canonicalKey: id.canonicalKey,
							displayName: memberName,
							triggerSpan: {
								start: tpl.bodyStart + memberStart,
								length: Math.max(1, memberEnd - memberStart),
							},
						}
					}
				} catch {
					return null
				}
			}
		}
		return null
	}
	/** Canonical identity at a native TS position via the checker. */
	const canonicalAtNativePosition = (
		fileName: string,
		position: number
	): { canonicalKey: string; displayName: string } | { refuse: string } | null => {
		const ctx = propertyContext()
		if (!ctx) return null
		try {
			const sf = ctx.program.getSourceFile?.(fileName) as unknown as AstNodeLike | undefined
			if (!sf) return null
			const node = deepestNodeAt(sf, position)
			if (!node) return null
			// Ask the checker for the property symbol at this node via the
			// parent type: walk up to a property access/identifier with a type.
			let sym: TsSymbolLike | undefined
			let name: string | undefined
			try {
				const t = ctx.checker.getTypeAtLocation?.(node)
				void t
			} catch {
				/* best-effort */
			}
			void sym
			void name
			return null
		} catch {
			return null
		}
	}
	void canonicalAtNativePosition
	/** Request-local index over current snapshots (tainted => decline). */
	const currentIndex = (): {
		files: import('./projectIndex').ProjectQueryFile[]
		tainted: boolean
	} | null => {
		const ctx = propertyContext()
		if (!ctx) return null
		try {
			return buildProjectQueryIndex(ctx.program, info.languageServiceHost, ctx.tag, (f, b, s) =>
				memberResolverFor(ctx.program, f, b, s)
			)
		} catch {
			return null
		}
	}
	/** Shared preflight: decline ambiguous/unsupported/stale property renames. */
	const preflightPropertyRename = (
		fileName: string,
		position: number
	): { info: unknown; canonicalKey: string } | { refuse: string } | null => {
		try {
			if (isRenameCancelledNow()) return { refuse: 'Rename cancelled.' }
			const atLq = canonicalAtLqPosition(fileName, position)
			if (atLq && 'refuse' in atLq) return atLq
			if (atLq && 'canonicalKey' in atLq) {
				const index = currentIndex()
				if (!index) return null
				if (index.tainted)
					return {
						refuse:
							'Cannot rename: a project file failed to analyze; retry after fixing diagnostics.',
					}
				const { decline } = collectPropertyRenameEdits(index, atLq.canonicalKey, ctxChecker(), {
					isCancelled: isRenameCancelledNow,
					supportsPrefixSuffix: true,
				})
				if (decline) return { refuse: renameDeclineMessage(decline, atLq.displayName) }
				return {
					info: {
						canRename: true as const,
						displayName: atLq.displayName,
						fullDisplayName: atLq.displayName,
						kind: 'property' as const,
						kindModifiers: '',
						triggerSpan: atLq.triggerSpan,
					},
					canonicalKey: atLq.canonicalKey,
				}
			}
			// Not an LQ member position: let native decide; TS-initiated
			// augmentation happens in the locations step.
			return null
		} catch {
			return { refuse: 'Cannot rename: property analysis failed.' }
		}
	}
	const ctxChecker = (): { getAliasedSymbol?(s: never): never | undefined } | undefined => {
		try {
			return propertyContext()?.checker as unknown as
				| { getAliasedSymbol?(s: never): never | undefined }
				| undefined
		} catch {
			return undefined
		}
	}
	const isRenameCancelledNow = (): boolean => {
		try {
			if (typeof (info.project as { isCancelled?: unknown })?.isCancelled === 'function') {
				return (info.project as { isCancelled(): boolean }).isCancelled()
			}
		} catch {
			/* best-effort */
		}
		return false
	}
	const renameDeclineMessage = (decline: string, name: string): string => {
		switch (decline) {
			case 'ambiguous-property':
				return `Cannot rename '${name}': the property resolves to several declarations.`
			case 'unsupported-target':
				return `Cannot rename '${name}': a same-spelled reference cannot be classified safely.`
			case 'unknown-write-target':
				return `Cannot rename '${name}': a write target key has an unknown shape.`
			case 'stale-snapshot':
				return 'Cannot rename: the request was cancelled or files changed; retry.'
			case 'analysis-failed':
				return 'Cannot rename: a project file failed to analyze; retry after fixing diagnostics.'
			case 'client-unsupported':
				return `Cannot rename '${name}': the client cannot represent shorthand edits.`
			default:
				return `Cannot rename '${name}': no safe rename locations.`
		}
	}
	/** Full bridge: native locations + matching LQ edits, deduplicated. */
	const resolvePropertyRename = (
		fileName: string,
		position: number,
		restArgs: unknown[]
	):
		| {
				fileName: string
				textSpan: { start: number; length: number }
				prefixText?: string
				suffixText?: string
		  }[]
		| null => {
		try {
			if (isRenameCancelledNow()) return null
			const ctx = propertyContext()
			if (!ctx) return null
			// LQ initiation: bridge to the ORIGINAL native rename at the
			// canonical declaration, then append matching LQ edits.
			const atLq = canonicalAtLqPosition(fileName, position)
			if (atLq && 'refuse' in atLq) return null
			if (atLq && 'canonicalKey' in atLq) {
				const first = canonicalDeclarationPosition(atLq.canonicalKey)
				const nativeAt = first
					? (
							priorFindRename as ((...a: unknown[]) => readonly unknown[] | undefined) | undefined
						)?.(first.fileName, first.position, ...nativeRenameArgs(restArgs))
					: undefined
				if (!nativeAt) return null
				const index = currentIndex()
				if (!index || index.tainted) return null
				const { edits, decline } = collectPropertyRenameEdits(
					index,
					atLq.canonicalKey,
					ctxChecker(),
					{
						isCancelled: isRenameCancelledNow,
						supportsPrefixSuffix: true,
					}
				)
				if (decline) return null
				return mergeRenameLocations(nativeAt as [], edits)
			}
			// TypeScript initiation: native locations first (preserving
			// refusals/preferences), then symbol-matched LQ edits.
			try {
				const native = (
					priorFindRename as ((...a: unknown[]) => readonly unknown[] | undefined) | undefined
				)?.(fileName, position, ...restArgs)
				if (!native) return null
				const key = canonicalKeyForNative(native)
				if (!key) return null
				const index = currentIndex()
				if (!index || index.tainted) return null
				const { edits, decline } = collectPropertyRenameEdits(index, key, ctxChecker(), {
					isCancelled: isRenameCancelledNow,
					supportsPrefixSuffix: true,
				})
				if (decline) return null
				return mergeRenameLocations(native as [], edits)
			} catch {
				return null
			}
		} catch {
			return null
		}
	}
	const nativeRenameArgs = (restArgs: unknown[]): unknown[] => {
		// findRenameLocations(file, pos, findInStrings, findInComments, providePrefixAndSuffix...).
		// Preserve caller preferences; default to strings+comments scanned.
		if (restArgs.length >= 2) return restArgs
		return [false, false]
	}
	const canonicalDeclarationPosition = (
		canonicalKey: string
	): { fileName: string; position: number } | null => {
		const [first] = canonicalKey.split('|')
		if (!first) return null
		// Key segments are `${file}:${start}:${end}`; the file may itself
		// contain colons, so the declaration position is the middle segment.
		const parts = first.split(':')
		if (parts.length < 3) return null
		const end = Number(parts.pop())
		const start = Number(parts.pop())
		const file = parts.join(':')
		if (!file || !Number.isFinite(start) || start < 0 || !Number.isFinite(end)) return null
		return { fileName: file, position: start }
	}
	const canonicalKeyForNative = (native: readonly unknown[]): string | null => {
		// Derive the canonical key from the native rename's own declaration
		// destinations: resolve each destination's property identity and
		// require unanimity. Mixed identities decline (null).
		try {
			const keys = new Set<string>()
			const ctx = propertyContext()
			if (!ctx) return null
			for (const loc of native as {
				fileName: string
				textSpan: { start: number; length: number }
			}[]) {
				const k = canonicalKeyAtDeclaration(ctx, loc.fileName, loc.textSpan.start)
				if (!k) return null
				keys.add(k)
			}
			if (keys.size !== 1) return null
			return [...keys][0]
		} catch {
			return null
		}
	}
	const canonicalKeyAtDeclaration = (
		ctx: { program: TsProgramLike; checker: TsTypeCheckerLike },
		fileName: string,
		position: number
	): string | null => {
		try {
			const sf = ctx.program.getSourceFile?.(fileName) as unknown as AstNodeLike | undefined
			if (!sf) return null
			const node = deepestNodeAt(sf, position)
			if (!node) return null
			// Resolve the symbol at this native location directly: works for
			// declarations and uses alike. Unwrap aliases, then canonicalize
			// through declaration file+offsets (unanimity checked by caller).
			const sym = ctx.checker.getSymbolAtLocation?.(node)
			if (!sym) return null
			let target = sym
			try {
				const aliased = ctx.checker.getAliasedSymbol?.(sym)
				if (aliased) target = aliased
			} catch {
				/* best-effort */
			}
			const declarations: { fileName: string; start: number; end: number }[] = []
			try {
				for (const d of (target.declarations ?? []) as TsDeclarationLike[]) {
					let df = ''
					try {
						df = d.getSourceFile?.()?.fileName ?? ''
					} catch {
						/* best-effort */
					}
					let ds = -1
					let de = -1
					try {
						const gs = d.getStart?.()
						const ge = d.getEnd?.()
						if (typeof gs === 'number') ds = gs
						else if (typeof d.pos === 'number') ds = d.pos
						if (typeof ge === 'number') de = ge
						else if (typeof d.end === 'number') de = d.end
					} catch {
						/* best-effort */
					}
					declarations.push({ fileName: df || fileName, start: ds, end: de })
				}
			} catch {
				/* best-effort */
			}
			if (declarations.length === 0) return null
			const distinct = new Set(declarations.map((d) => `${d.fileName}:${d.start}:${d.end}`))
			return [...distinct].sort().join('|')
		} catch {
			return null
		}
	}
	const mergeRenameLocations = (
		native: readonly {
			fileName: string
			textSpan: { start: number; length: number }
			prefixText?: string
			suffixText?: string
		}[],
		extra: {
			fileName: string
			textSpan: { start: number; length: number }
			prefixText?: string
			suffixText?: string
		}[]
	): {
		fileName: string
		textSpan: { start: number; length: number }
		prefixText?: string
		suffixText?: string
	}[] => {
		const out = [...native] as {
			fileName: string
			textSpan: { start: number; length: number }
			prefixText?: string
			suffixText?: string
		}[]
		const seen = new Set(
			native.map(
				(l) =>
					`${l.fileName}:${l.textSpan.start}:${l.textSpan.length}:${l.prefixText ?? ''}:${l.suffixText ?? ''}`
			)
		)
		for (const e of extra) {
			const k = `${e.fileName}:${e.textSpan.start}:${e.textSpan.length}:${e.prefixText ?? ''}:${e.suffixText ?? ''}`
			if (seen.has(k)) continue
			// Conflicting/overlapping spans for the same file decline by
			// omission of the conflicting extra (native wins).
			let overlap = false
			for (const l of out) {
				if (l.fileName !== e.fileName) continue
				const a0 = l.textSpan.start
				const a1 = a0 + l.textSpan.length
				const b0 = e.textSpan.start
				const b1 = b0 + e.textSpan.length
				if (b0 < a1 && a0 < b1) {
					overlap = true
					break
				}
			}
			if (overlap) continue
			seen.add(k)
			out.push(e)
		}
		return out
	}

	return proxy
}

function init(): {
	create: typeof create
	onConfigurationChanged(config: LqTsServerPluginOptions): void
} {
	// TS Server calls this module hook for configurePlugin requests. Read the
	// latest value per request so existing and future projects both receive it.
	let configuration: LqTsServerPluginOptions | undefined
	return {
		create: (info) => create(info, () => configuration),
		onConfigurationChanged(config) {
			configuration = {
				tagName: typeof config?.tagName === 'string' ? config.tagName : DEFAULT_LQ_TAG,
			}
		},
	}
}

/** Minimal structural view of a TS AST node (no `typescript` import needed). */
interface AstNodeLike {
	getStart?(): number
	getEnd?(): number
	getChildren?(): AstNodeLike[]
	forEachChild?(cb: (n: AstNodeLike) => void): void
	text?: string
}

/** Deepest node containing `pos` (by text span), or undefined. */
/**
 * Single-path AST lookup (optimise-lq-langserv 2.1): descend only into
 * containing spans via one semantic-child path (`forEachChild`); `getChildren`
 * is a fallback only when `forEachChild` is unavailable. Never both for one
 * traversal: real TS nodes expose overlapping children. `visits` counts node
 * visits when provided (instrumented traversal-budget tests).
 */
export function deepestNodeAt(
	root: AstNodeLike,
	pos: number,
	visits?: { count: number }
): AstNodeLike | undefined {
	let best: AstNodeLike | undefined
	const contains = (n: AstNodeLike): boolean => {
		try {
			const s = n.getStart?.()
			const e = n.getEnd?.()
			return typeof s === 'number' && typeof e === 'number' && s <= pos && pos < e
		} catch {
			return false
		}
	}
	const visit = (n: AstNodeLike): void => {
		if (!contains(n)) return
		if (visits) visits.count++
		best = n
		// Descend only into children containing the position.
		const kids = semanticChildren(n)
		for (const c of kids) {
			if (contains(c)) visit(c)
		}
	}
	visit(root)
	return best
}
/** One semantic-child path: `forEachChild` when available, else `getChildren`. */
function semanticChildren(n: AstNodeLike): AstNodeLike[] {
	if (typeof n.forEachChild === 'function') {
		const out: AstNodeLike[] = []
		try {
			n.forEachChild?.((c) => {
				out.push(c)
			})
		} catch {
			return out
		}
		return out
	}
	try {
		return [...(n.getChildren?.() ?? [])]
	} catch {
		return []
	}
}

/** Balanced `${...}` inner-expression absolute spans for one template body. */
function placeholderAbsoluteSpans(
	body: string,
	bodyStartAbs: number
): Array<{ index: number; exprStart: number; exprEnd: number }> {
	const out: Array<{ index: number; exprStart: number; exprEnd: number }> = []
	let i = 0
	let n = 0
	while (i < body.length) {
		if (body[i] === '$' && body[i + 1] === '{') {
			let depth = 1
			let j = i + 2
			while (j < body.length && depth > 0) {
				if (body[j] === '{') depth++
				else if (body[j] === '}') depth--
				j++
			}
			out.push({ index: n++, exprStart: bodyStartAbs + i + 2, exprEnd: bodyStartAbs + j - 1 })
			i = j
		} else {
			i++
		}
	}
	return out
}

/**
 * Build a per-template element resolver from a TS program: for placeholder
 * index `i`, read the type at the placeholder's expression span, unwrap
 * `T[]`/`Array<T>` to `T`, and return `T`'s members. Anything unresolved
 * yields null (skip), so diagnostics degrade to the syntax-only path.
 */
export function makeTemplateResolver(
	program: TsProgramLike | undefined,
	fileName: string,
	body: string,
	bodyStartAbs: number,
	requestCache?: Map<number, Map<string, { typeString: string; symbol?: TsSymbolLike }> | null>
): (placeholderIndex: number) => ElementProps | null {
	const members = makeMemberResolver(program, fileName, body, bodyStartAbs, requestCache)
	return (placeholderIndex: number): ElementProps | null => {
		const resolved = members(placeholderIndex)
		if (!resolved) return null
		// Lazy display map (2.3): keys enumerate without rendering; each
		// member's type renders only when actually read (hover/comparison).
		// Backed by the resolver entries so a single render is cached.
		return new LazyDisplayMap(resolved)
	}
}
/** Lazily-rendered `ElementProps`: Map-compatible for key enumeration and
 * per-member reads; iteration yields `[name, rendered]` only for the entry
 * actually visited. `size`, `has`, `keys`, and `get` never render other
 * members; completion filtering/hover read one member at a time. */
class LazyDisplayMap implements ReadonlyMap<string, string> {
	private readonly backing: ReadonlyMap<string, { typeString: string; symbol?: unknown }>
	constructor(backing: ReadonlyMap<string, { typeString: string; symbol?: unknown }>) {
		this.backing = backing
	}
	get(name: string): string | undefined {
		return this.backing.get(name)?.typeString
	}
	has(name: string): boolean {
		return this.backing.has(name)
	}
	get size(): number {
		return this.backing.size
	}
	keys(): MapIterator<string> {
		return this.backing.keys() as unknown as MapIterator<string>
	}
	values(): MapIterator<string> {
		const backing = this.backing
		function* gen(): Generator<string, void, void> {
			for (const [, entry] of backing) yield entry.typeString
		}
		return gen() as unknown as MapIterator<string>
	}
	entries(): MapIterator<[string, string]> {
		const backing = this.backing
		function* gen(): Generator<[string, string], void, void> {
			for (const [name, entry] of backing) yield [name, entry.typeString]
		}
		return gen() as unknown as MapIterator<[string, string]>
	}
	[Symbol.iterator](): MapIterator<[string, string]> {
		return this.entries()
	}
	forEach(
		cb: (value: string, key: string, map: ReadonlyMap<string, string>) => void,
		thisArg?: unknown
	): void {
		for (const [name, entry] of this.backing) cb.call(thisArg, entry.typeString, name, this)
	}
}

/**
 * Symbol-backed element resolver: like `makeTemplateResolver` but retains
 * each property's TS symbol alongside the display type, so property
 * identity (aliases, inheritance, instantiations) resolves through
 * declaration-backed canonical keys. Falls back to display-only members
 * where checker APIs are unavailable (fakes, older hosts).
 */
/**
 * Symbol-backed element resolver with request-local memoization and lazy type
 * rendering (optimise-lq-langserv 2.2/2.3): repeated resolver calls for one
 * placeholder reuse one traversal/enumeration; member NAMES/symbols enumerate
 * eagerly while display TYPES render lazily per property (wide-type completion
 * never renders all property types). Successful and stable unknown lookups
 * memoize within the request; unexpected checker failures do not publish.
 */
export function makeMemberResolver(
	program: TsProgramLike | undefined,
	fileName: string,
	body: string,
	bodyStartAbs: number,
	requestCache?: Map<number, Map<string, { typeString: string; symbol?: TsSymbolLike }> | null>
): (placeholderIndex: number) => Map<string, { typeString: string; symbol?: TsSymbolLike }> | null {
	let sf: TsSourceFileLike | undefined
	let checker: TsTypeCheckerLike | undefined
	try {
		sf = program?.getSourceFile?.(fileName) as TsSourceFileLike | undefined
		checker = program?.getTypeChecker?.()
	} catch {
		return () => null
	}
	if (!sf || !checker) return () => null
	const spans = placeholderAbsoluteSpans(body, bodyStartAbs)
	const root = sf as unknown as AstNodeLike
	const memo =
		requestCache ??
		new Map<number, Map<string, { typeString: string; symbol?: TsSymbolLike }> | null>()
	return (
		placeholderIndex: number
	): Map<string, { typeString: string; symbol?: TsSymbolLike }> | null => {
		if (memo.has(placeholderIndex)) return memo.get(placeholderIndex) ?? null
		try {
			const span = spans.find((s) => s.index === placeholderIndex)
			if (!span) {
				memo.set(placeholderIndex, null)
				return null
			}
			countLqPhase('astLookup')
			const node = deepestNodeAt(root, span.exprStart)
			if (!node) {
				memo.set(placeholderIndex, null)
				return null
			}
			const t = checker?.getTypeAtLocation?.(node)
			if (!t) {
				memo.set(placeholderIndex, null)
				return null
			}
			let element = t
			if (checker?.isArrayType?.(t)) {
				const el = checker?.getElementTypeOfArrayType?.(t)
				if (el) element = el
			} else {
				const args = checker?.getTypeArguments?.(t)
				const target = (t as { target?: unknown }).target
				if (args && args.length === 1 && target !== undefined) element = args[0]
			}
			countLqPhase('memberEnum')
			const props = checker?.getPropertiesOfType?.(element) ?? []
			// Names/symbols enumerate now; display types render lazily per
			// property (2.3): completion enumerates keys without rendering.
			// Each entry caches its own rendered string after first access.
			const out = new Map<string, { typeString: string; symbol?: TsSymbolLike }>()
			for (const p of props) {
				const sym: TsSymbolLike = p
				const box: { rendered?: string; failed?: boolean } = {}
				const entry: { typeString: string; symbol?: TsSymbolLike } = {} as {
					typeString: string
					symbol?: TsSymbolLike
				}
				Object.defineProperty(entry, 'typeString', {
					get(): string {
						if (box.rendered === undefined && !box.failed) {
							try {
								countLqPhase('memberRender')
								const pt = checker?.getTypeOfSymbol?.(sym)
								box.rendered = checker?.typeToString?.(pt as TsTypeLike) ?? 'unknown'
							} catch {
								box.failed = true
								box.rendered = 'unknown'
							}
						}
						return box.rendered as string
					},
					enumerable: true,
					configurable: false,
				})
				entry.symbol = sym
				out.set(p.name, entry)
			}
			memo.set(placeholderIndex, out)
			return out
		} catch {
			return null
		}
	}
}

/** Canonical property identity for a bound member: alias-unwrap + declarations. */
function propertyIdentityFor(
	checker: TsTypeCheckerLike | undefined,
	members: (i: number) => Map<string, { typeString: string; symbol?: TsSymbolLike }> | null,
	analysis: { resolveVar(n: string): unknown },
	rangeVar: string,
	member: string
): { ambiguous: boolean; declarations: { fileName: string; start: number; end: number }[] } | null {
	try {
		if (!checker || !member) return null
		const bound = (analysis.resolveVar as (n: string) => { props: unknown } | null)(rangeVar)
		void bound
		// Re-resolve the member symbol via the member map (source-of-truth row).
		// NOTE: analysis.resolveVar returns display-only props; the symbol comes
		// from a fresh member lookup at the same placeholder. We find the
		// placeholder by reusing the member resolver across indexes is
		// unnecessary: makeMemberResolver is per-template, so scan index 0..16.
		let symbol: TsSymbolLike | undefined
		for (let i = 0; i < 16; i++) {
			const m = members(i)
			if (m?.has(member)) {
				symbol = m.get(member)?.symbol
				break
			}
		}
		if (!symbol) return null
		let target = symbol
		try {
			const aliased = checker.getAliasedSymbol?.(symbol)
			if (aliased) target = aliased
		} catch {
			/* best-effort */
		}
		const declarations: { fileName: string; start: number; end: number }[] = []
		try {
			for (const d of (target.declarations ?? []) as TsDeclarationLike[]) {
				let fileName2 = ''
				try {
					fileName2 = d.getSourceFile?.()?.fileName ?? ''
				} catch {
					/* best-effort */
				}
				let start = -1
				let end = -1
				try {
					const gs = d.getStart?.()
					const ge = d.getEnd?.()
					if (typeof gs === 'number') start = gs
					else if (typeof d.pos === 'number') start = d.pos
					if (typeof ge === 'number') end = ge
					else if (typeof d.end === 'number') end = d.end
				} catch {
					/* best-effort */
				}
				declarations.push({ fileName: fileName2, start, end })
			}
		} catch {
			/* best-effort */
		}
		const distinct = new Set(declarations.map((d) => `${d.fileName}:${d.start}:${d.end}`))
		const files = new Set(declarations.map((d) => d.fileName))
		return { ambiguous: distinct.size > 1 && files.size > 1, declarations }
	} catch {
		return null
	}
}

/** Structured kind for an LQ diagnostic message (additive; text unchanged). */
export type LqDiagnosticKind =
	| 'unknown-member'
	| 'unknown-variable'
	| 'unknown-selected-property'
	| 'type-mismatch'
	| 'syntax'
	| 'other'

/** Classify an LQ diagnostic message without changing its text. */
export function classifyLqDiagnostic(message: string): {
	kind: LqDiagnosticKind
	reference: string | null
} {
	const ref = message.match(/'([^']+)'/)?.[1] ?? null
	if (/unknown range variable/.test(message)) {
		if (ref?.includes('.')) return { kind: 'unknown-member', reference: ref }
		return { kind: 'unknown-variable', reference: ref }
	}
	if (/unknown selected property/.test(message))
		return { kind: 'unknown-selected-property', reference: ref }
	if (/type mismatch/.test(message)) return { kind: 'type-mismatch', reference: null }
	return { kind: /^lq: clause/.test(message) ? 'syntax' : 'other', reference: ref }
}

/** Damerau-Levenshtein distance (adjacent transposition = 1) for spelling rank. */
export function spellingDistance(a: string, b: string): number {
	const m = a.length
	const n = b.length
	if (m === 0) return n
	if (n === 0) return m
	const d: number[][] = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)])
	for (let j = 0; j <= n; j++) d[0][j] = j
	for (let i = 1; i <= m; i++) {
		for (let j = 1; j <= n; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1
			d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
				d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + cost)
			}
		}
	}
	return d[m][n]
}

/** Deterministic spelling candidates: distance then spelling. Thresholds: <=4 chars allow 1 edit, longer allow 2. */
export function spellingCandidates(misspelled: string, known: readonly string[]): string[] {
	const maxDist = misspelled.length <= 4 ? 1 : 2
	return [...known]
		.map((c) => ({ c, d: spellingDistance(misspelled, c) }))
		.filter((x) => x.d > 0 && x.d <= maxDist)
		.sort((x, y) => x.d - y.d || (x.c < y.c ? -1 : x.c > y.c ? 1 : 0))
		.map((x) => x.c)
}

/** Build spelling quick-fix actions for one unknown member/variable reference. */
function spellingFixesFor(
	program: TsProgramLike | undefined,
	fileName: string,
	body: string,
	bodyStartAbs: number,
	reference: string,
	diagAbsStart: number
):
	| {
			fixName: string
			description: string
			changes: {
				fileName: string
				textChanges: { span: { start: number; length: number }; newText: string }[]
			}[]
	  }[]
	| null {
	try {
		const parts = reference.split('.')
		const members = makeMemberResolver(program, fileName, body, bodyStartAbs)
		const resolve: ElementResolver = (i: number) => {
			const r = members(i)
			if (!r) return null
			const out = new Map<string, string>()
			for (const [k, v] of r) out.set(k, v.typeString)
			return out
		}
		const analysis = analyzeTemplate(body, resolve)
		if (!analysis) return null
		if (parts.length === 2) {
			const [rangeVar, misspelled] = parts
			if (!analysis.visibleVars.includes(rangeVar)) return null
			const bound = analysis.resolveVar(rangeVar)
			if (!bound) return null
			const candidates = spellingCandidates(misspelled, [...bound.props.keys()])
			if (candidates.length === 0) return null
			// Locate the exact diagnosed occurrence: match the reference whose
			// token start equals the diagnostic span (repeated fragments safe).
			// Recompute against the current snapshot: stale offsets decline.
			const refs = collectReferences(analysis)
			const hit = refs.find(
				(r) =>
					r.role === 'direct-member' &&
					r.rangeVar === rangeVar &&
					r.member === misspelled &&
					bodyStartAbs + r.start - rangeVar.length - 1 === diagAbsStart
			)
			if (!hit) return null
			const memberStartAbs = bodyStartAbs + hit.start
			return candidates.map((c) => ({
				fixName: 'lqSpelling',
				description: `Change '${misspelled}' to '${c}'`,
				changes: [
					{
						fileName,
						textChanges: [
							{ span: { start: memberStartAbs, length: misspelled.length }, newText: c },
						],
					},
				],
			}))
		}
		// Bare unknown variable: suggest visible bindings only, at the exact span.
		const candidates = spellingCandidates(reference, analysis.visibleVars)
		if (candidates.length === 0) return null
		if (
			body.slice(diagAbsStart - bodyStartAbs, diagAbsStart - bodyStartAbs + reference.length) !==
			reference
		)
			return null
		return candidates.map((c) => ({
			fixName: 'lqSpelling',
			description: `Change '${reference}' to '${c}'`,
			changes: [
				{
					fileName,
					textChanges: [{ span: { start: diagAbsStart, length: reference.length }, newText: c }],
				},
			],
		}))
	} catch {
		return null
	}
}

export const LqServerPlugin = { name: 'lq-editors', findLqTemplates, diagnosticsFor, create }
export default init
