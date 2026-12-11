/**
 * `@linq.ts/lq-editors` — editor-surplus language service (private, never on npm).
 *
 * TypeScript Server plugin first, LSP wrapper second. Distributed via editor
 * channels (VS Marketplace / OpenVSX / direct download, Marketplace id
 * `linq-ts.lq`), never installed by `npm install` of the library.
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
import { checkSingleFromTemplate, checkWriteTemplate, type ElementProps } from './typecheck'

export type { LqTemplateInfo } from './types'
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

export interface LqTsServerPluginInfo {
	languageService: {
		getSemanticDiagnostics?(fileName: string): readonly unknown[]
		[key: string]: unknown
	}
	languageServiceHost: {
		readFile?(fileName: string): string | undefined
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
}

export interface TsTypeCheckerLike {
	getTypeAtLocation?(node: unknown): TsTypeLike
	isArrayType?(t: TsTypeLike): boolean
	getElementTypeOfArrayType?(t: TsTypeLike): TsTypeLike | undefined
	getTypeArguments?(t: TsTypeLike): readonly TsTypeLike[]
	getPropertiesOfType?(t: TsTypeLike): readonly TsSymbolLike[]
	getTypeOfSymbol?(s: TsSymbolLike): TsTypeLike
	typeToString?(t: TsTypeLike): string
}

export interface TsSourceFileLike {
	fileName?: string
	text?: string
}

export interface TsProgramLike {
	getSourceFile?(fileName: string): TsSourceFileLike | undefined
	getTypeChecker?(): TsTypeCheckerLike | undefined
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
	return undefined
}

export function create(info: LqTsServerPluginInfo): LqTsServerPluginInfo['languageService'] {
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
		const freshTsconfig = readTsconfigTag(info.project) ?? tsconfigTag
		const tag = resolveTag(freshTsconfig, configuredTag)
		let ranges: { start: number; end: number; message: string }[] = []
		try {
			ranges = validateSourceWithRanges(source, fileName, tag)
		} catch {
			return prev
		}
		// Placeholder-aware single-from checking via the TS program (best
		// effort; the syntax-only ranges above always run). Each template gets
		// its own resolver so `${...}` indexes resolve per template body.
		try {
			const program = info.project?.getLanguageService?.()?.getProgram?.()
			if (program) {
				for (const t of findLqTemplates(source, tag)) {
					const inner = source.slice(t.start, t.end)
					const openRel = inner.indexOf(String.fromCharCode(96))
					if (openRel === -1) continue
					const bodyStart = t.start + openRel + 1
					const body = source.slice(bodyStart, t.end - 1)
					const resolve = makeTemplateResolver(program, fileName, body, bodyStart)
					// Write templates bind their target / insertion-source
					// variables; read templates use the single-from path.
					// Dynamic sources stay runtime-authoritative: an unresolvable
					// placeholder degrades to the syntax-only ranges above.
					const write = checkWriteTemplate(body, resolve)
					if (write !== null) {
						for (const d of write) {
							ranges.push({ start: t.start, end: t.end, message: d.message })
						}
						continue
					}
					for (const d of checkSingleFromTemplate(body, resolve)) {
						// Template-local clause fragment -> source offset: find the
						// fragment text after the template start.
						ranges.push({ start: t.start, end: t.end, message: d.message })
					}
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
	return proxy
}

function init(): { create: typeof create } {
	return { create }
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
function deepestNodeAt(root: AstNodeLike, pos: number): AstNodeLike | undefined {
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
		best = n
		try {
			n.forEachChild?.((c) => visit(c))
		} catch {
			/* leaf */
		}
		if (n.getChildren) {
			try {
				for (const c of n.getChildren?.() ?? []) visit(c)
			} catch {
				/* leaf */
			}
		}
	}
	visit(root)
	return best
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
	bodyStartAbs: number
): (placeholderIndex: number) => ElementProps | null {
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
	return (placeholderIndex: number): ElementProps | null => {
		try {
			const span = spans.find((s) => s.index === placeholderIndex)
			if (!span) return null
			const node = deepestNodeAt(root, span.exprStart)
			if (!node) return null
			const t = checker?.getTypeAtLocation?.(node)
			if (!t) return null
			let element = t
			if (checker?.isArrayType?.(t)) {
				const el = checker?.getElementTypeOfArrayType?.(t)
				if (el) element = el
			} else {
				const args = checker?.getTypeArguments?.(t)
				const target = (t as { target?: unknown }).target
				if (args && args.length === 1 && target !== undefined) element = args[0]
			}
			const props = checker?.getPropertiesOfType?.(element) ?? []
			const out = new Map<string, string>()
			for (const p of props) {
				try {
					const pt = checker?.getTypeOfSymbol?.(p)
					out.set(p.name, checker?.typeToString?.(pt as TsTypeLike) ?? 'unknown')
				} catch {
					out.set(p.name, 'unknown')
				}
			}
			return out
		} catch {
			return null
		}
	}
}

export const LqServerPlugin = { name: 'lq-editors', findLqTemplates, diagnosticsFor, create }
export default init
