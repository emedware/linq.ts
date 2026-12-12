/**
 * VSCode extension host entry (bundled to `generated/vscode-lq/dist/`).
 *
 * Registers a `DocumentSemanticTokensProvider` for TS/TSX/JS that colours
 * the configured tag (`lq.tagName`, default `"lq"`) by re-scanning with
 * `findLqTemplates(source, tag)`. The static injection grammar covers the
 * default tag; this provider covers custom tags and stays in sync because
 * both derive ranges from the same scanner + `grammar-def.ts` vocabulary
 * (via `@linq.ts/lq/grammars` `expressionRules()` -- no literal clause
 * lists live here).
 */

import { GRAMMAR_DEF, operatorAlternation } from '@linq.ts/lq/grammars'
import { findLqTemplates } from '@linq.ts/lq/plugin'
import type * as vscodeTypes from 'vscode'

/** Shared legend: clause/contextual keywords stay `keyword` + `variable` so
existing themes keep working; expression positions add sibling types. */
export const LQ_TOKEN_TYPES = [
	'keyword',
	'variable',
	'string',
	'number',
	'operator',
	'property',
	'method',
] as const

export const LQ_TOKEN_MODIFIERS = ['declaration'] as const

export type LqTokenType = (typeof LQ_TOKEN_TYPES)[number]
export type LqTokenModifier = (typeof LQ_TOKEN_MODIFIERS)[number]

export interface LqLegend {
	tokenTypes: LqTokenType[]
	tokenModifiers: LqTokenModifier[]
}

/** Test/host helper: a legend with the full LQ token/modifier vocabulary. */
export function makeLegend(): LqLegend {
	return { tokenTypes: [...LQ_TOKEN_TYPES], tokenModifiers: [...LQ_TOKEN_MODIFIERS] }
}

/**
 * Right-to-left placeholder span scanner: finds every *innermost* `${...}`
 * without nesting confusion (the outer-scan limitation from
 * `findLqTemplates` is inherited: an unbalanced `}` ends at the first
 * closer, matching the opaque-span contract).
 */
function placeholderSpans(body: string): Array<{ start: number; end: number }> {
	const spans: Array<{ start: number; end: number }> = []
	let depth = 0
	let innerStart = -1
	for (let i = body.length - 1; i >= 0; i--) {
		const ch = body[i]
		if (ch === '}') {
			if (depth === 0) innerStart = i
			depth++
		} else if (ch === '{' && i > 0 && body[i - 1] === '$') {
			if (depth > 0) {
				depth--
				if (depth === 0 && innerStart !== -1) {
					spans.push({ start: i - 1, end: innerStart + 1 })
					innerStart = -1
				}
			}
		}
	}
	return spans
}

function inSpans(pos: number, spans: Array<{ start: number; end: number }>): boolean {
	for (const s of spans) {
		if (pos >= s.start && pos < s.end) return true
	}
	return false
}

/** Mask `${...}` + string literals to spaces so operator/keyword scans skip them. */
function maskBody(body: string, spans: Array<{ start: number; end: number }>): string {
	const chars = body.split('')
	for (const s of spans) {
		for (let i = s.start; i < s.end; i++) chars[i] = ' '
	}
	let quote: string | null = null
	for (let i = 0; i < chars.length; i++) {
		if (chars[i] === ' ') continue
		const ch = body[i]
		if (quote === null) {
			if (ch === '"' || ch === "'" || ch === '`') {
				quote = ch
				chars[i] = ' '
			}
		} else if (ch === '\\') {
			chars[i] = ' '
			if (i + 1 < chars.length && chars[i + 1] !== ' ') chars[i + 1] = ' '
			i++
		} else if (ch === quote) {
			quote = null
			chars[i] = ' '
		} else {
			chars[i] = ' '
		}
	}
	return chars.join('')
}

function maskStringsOnly(body: string): {
	masked: string
	ranges: Array<{ start: number; end: number }>
} {
	const chars = body.split('')
	const ranges: Array<{ start: number; end: number }> = []
	let quote: string | null = null
	let start = -1
	for (let i = 0; i < body.length; i++) {
		const ch = body[i]
		if (quote === null) {
			if (ch === '"' || ch === "'" || ch === '`') {
				quote = ch
				start = i
			}
		} else if (ch === '\\') {
			i++
		} else if (ch === quote) {
			ranges.push({ start, end: i + 1 })
			quote = null
		}
	}
	for (const r of ranges) {
		for (let i = r.start; i < r.end; i++) chars[i] = ' '
	}
	return { masked: chars.join(''), ranges }
}

export interface TokenMatch {
	start: number
	end: number
	type: LqTokenType
	modifier?: LqTokenModifier
}

/**
 * Ordered expression tokenizer over one template body, mirroring
 * `expressionRules()` ordering: strings/placeholders first (opaque),
 * calls before keywords, member-guarded keywords, properties, constants,
 * numbers, operators, punctuation last. Emits matches for one scope pass at
 * a time, skipping anything already claimed or masked.
 */
export function tokenizeExpressionBody(
	body: string,
	clauses: string[],
	contextual: string[],
	calls: string[],
	constants: string[],
	operatorAlternation: string
): TokenMatch[] {
	const out: TokenMatch[] = []
	const claimed = new Array<boolean>(body.length).fill(false)
	const claim = (s: number, e: number): boolean => {
		for (let i = s; i < e; i++) if (claimed[i]) return false
		for (let i = s; i < e; i++) claimed[i] = true
		return true
	}
	const spans = placeholderSpans(body)
	for (const s of spans) {
		if (claim(s.start, s.end)) out.push({ start: s.start, end: s.end, type: 'variable' })
	}
	const { masked: strMasked, ranges: strRanges } = maskStringsOnly(body)
	for (const r of strRanges) {
		if (claim(r.start, r.end)) out.push({ start: r.start, end: r.end, type: 'string' })
	}
	const masked = maskBody(body, spans)
	// calls: `.count(`, `.startsWith(`, `Math.floor(` -- method name spans
	const callAlt = calls.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
	const callRe = new RegExp(`\\.(${callAlt})\\b(?=\\s*\\()`, 'g')
	for (const m of strMasked.matchAll(callRe)) {
		const dotAt = m.index ?? 0
		if (inSpans(dotAt, spans)) continue
		const nameStart = dotAt + 1
		const nameEnd = nameStart + m[1].length
		if (claim(nameStart, nameEnd)) out.push({ start: nameStart, end: nameEnd, type: 'method' })
	}
	// member access `.key` (whatever `.call(` did not claim)
	const memberRe = /\.([A-Za-z_][A-Za-z0-9_]*)/g
	for (const m of masked.matchAll(memberRe)) {
		const dotAt = m.index ?? 0
		const nameStart = dotAt + 1
		const nameEnd = nameStart + m[1].length
		if (claimed.slice(nameStart, nameEnd).some(Boolean)) continue
		if (claim(nameStart, nameEnd)) out.push({ start: nameStart, end: nameEnd, type: 'property' })
	}
	// keywords with the member-position guard (`u.where` stays a property)
	const esc = (w: string): string => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	const kwRe = new RegExp(`(?<![.A-Za-z0-9_])\\b(${clauses.map(esc).join('|')})\\b`, 'g')
	const ctxRe = new RegExp(`(?<![.A-Za-z0-9_])\\b(${contextual.map(esc).join('|')})\\b`, 'g')
	for (const m of masked.matchAll(kwRe)) {
		const s = m.index ?? 0
		if (claim(s, s + m[0].length)) out.push({ start: s, end: s + m[1].length, type: 'keyword' })
	}
	for (const m of masked.matchAll(ctxRe)) {
		const s = m.index ?? 0
		if (claim(s, s + m[0].length)) out.push({ start: s, end: s + m[1].length, type: 'keyword' })
	}
	// range-variable declarations: `from <v>`, `join <v>`, `into <v>` —
	// plus write heads: `update <v> in`, `delete <v> in`, and the
	// source-driven insert continuation `from <v> in` (already covered
	// by the `from` arm, kept here for the head-position `update`/`delete`).
	const declRe = /\b(?:from|join|into|update|delete)\s+([A-Za-z_][A-Za-z0-9_]*)/g
	for (const m of masked.matchAll(declRe)) {
		const full = m[0]
		const name = m[1]
		const nameStart = (m.index ?? 0) + full.length - name.length
		const existing = out.find((t) => t.start === nameStart && t.end === nameStart + name.length)
		if (existing) existing.modifier = 'declaration'
		else if (claim(nameStart, nameStart + name.length))
			out.push({
				start: nameStart,
				end: nameStart + name.length,
				type: 'variable',
				modifier: 'declaration',
			})
	}
	// constants, numbers
	const constRe = new RegExp(`\\b(${constants.map(esc).join('|')})\\b`, 'g')
	for (const m of masked.matchAll(constRe)) {
		const s = m.index ?? 0
		if (claim(s, s + m[0].length)) out.push({ start: s, end: s + m[1].length, type: 'number' })
	}
	const numRe = /\b\d+(?:\.\d+)?\b/g
	for (const m of masked.matchAll(numRe)) {
		const s = m.index ?? 0
		if (claim(s, s + m[0].length)) out.push({ start: s, end: s + m[0].length, type: 'number' })
	}
	// operators (longest-first alternation from the shared vocabulary)
	const opRe = new RegExp(`(${operatorAlternation})`, 'g')
	for (const m of masked.matchAll(opRe)) {
		const s = m.index ?? 0
		if (claim(s, s + m[0].length)) out.push({ start: s, end: s + m[1].length, type: 'operator' })
	}
	// bare identifiers bound to a declared range var become `variable`
	const rangeVars = new Set<string>()
	for (const t of out) {
		if (t.modifier === 'declaration') rangeVars.add(body.slice(t.start, t.end))
	}
	const identRe = /[A-Za-z_][A-Za-z0-9_]*/g
	for (const m of masked.matchAll(identRe)) {
		const s = m.index ?? 0
		if (claimed.slice(s, s + m[0].length).some(Boolean)) continue
		if (!rangeVars.has(m[0])) continue
		const before = s > 0 ? body[s - 1] : ''
		if (before === '.') continue
		if (claim(s, s + m[0].length)) out.push({ start: s, end: s + m[0].length, type: 'variable' })
	}
	return out.sort((a, b) => a.start - b.start)
}

export function computeSemanticTokens(
	source: string,
	tag: string,
	legend: { tokenTypes: string[]; tokenModifiers: string[] }
): { data: number[] } {
	const data: number[] = []
	const typeIdx = (t: LqTokenType): number => legend.tokenTypes.indexOf(t)
	const modIdx = (m: LqTokenModifier): number => legend.tokenModifiers.indexOf(m)
	for (const t of findLqTemplates(source, tag)) {
		// Template-local coordinates: the body is the text between the tag's
		// opening backtick (after any `<...>` generics) and the closing one.
		const inner = source.slice(t.start, t.end)
		const openRel = inner.indexOf(String.fromCharCode(96))
		if (openRel === -1) continue
		const bodyStart = t.start + openRel + 1
		const body = source.slice(bodyStart, t.end - 1)
		const push = (
			absStart: number,
			absEnd: number,
			type: LqTokenType,
			modifier?: LqTokenModifier
		): void => {
			const ti = typeIdx(type)
			if (ti < 0 || absEnd <= absStart) return
			let mod = 0
			if (modifier) {
				const mi = modIdx(modifier)
				if (mi >= 0) mod = 1 << mi
			}
			const before = source.slice(0, absStart)
			const line = (before.match(/\n/g) ?? []).length
			const lineStart = before.lastIndexOf('\n') + 1
			data.push(line, absStart - lineStart, absEnd - absStart, ti, mod)
		}
		// Single-source: vocabulary comes from `GRAMMAR_DEF` (no literals).
		const clauses: string[] = GRAMMAR_DEF.clauses
		const contextual: string[] = GRAMMAR_DEF.contextual
		const calls: string[] = GRAMMAR_DEF.expressions.calls
		const constants: string[] = GRAMMAR_DEF.expressions.constants
		const opAlt: string = operatorAlternation()
		for (const tok of tokenizeExpressionBody(body, clauses, contextual, calls, constants, opAlt)) {
			push(bodyStart + tok.start, bodyStart + tok.end, tok.type, tok.modifier)
		}
	}
	return { data }
}

export async function activate(context: vscodeTypes.ExtensionContext): Promise<void> {
	// Load the host API here so token helpers also run outside VSCode.
	const vscode: typeof vscodeTypes = require('vscode')
	const selector: vscodeTypes.DocumentSelector = [
		{ language: 'typescript' },
		{ language: 'typescriptreact' },
		{ language: 'javascript' },
	]
	const legend = new vscode.SemanticTokensLegend([...LQ_TOKEN_TYPES], [...LQ_TOKEN_MODIFIERS])
	const changed = new vscode.EventEmitter<void>()
	context.subscriptions.push(
		changed,
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration('lq.tagName')) changed.fire()
		})
	)
	const provider: vscodeTypes.DocumentSemanticTokensProvider = {
		onDidChangeSemanticTokens: changed.event,
		provideDocumentSemanticTokens(
			document: vscodeTypes.TextDocument
		): vscodeTypes.ProviderResult<vscodeTypes.SemanticTokens> {
			const tag = getConfiguredTag((key) => vscode.workspace.getConfiguration().get<string>(key))
			const { data } = computeSemanticTokens(document.getText(), tag, {
				tokenTypes: legend.tokenTypes,
				tokenModifiers: legend.tokenModifiers,
			})
			const builder = new vscode.SemanticTokensBuilder(legend)
			for (let i = 0; i + 4 < data.length + 1; i += 5) {
				builder.push(data[i], data[i + 1], data[i + 2], data[i + 3], data[i + 4])
			}
			return builder.build()
		},
	}
	context.subscriptions.push(
		vscode.languages.registerDocumentSemanticTokensProvider(selector, provider, legend)
	)
	await configureTypeScriptPlugin(vscode, context)
}

/** Forward startup and live settings through VS Code's supported TS plugin API. */
export async function configureTypeScriptPlugin(
	host: Pick<typeof vscodeTypes, 'extensions' | 'workspace'>,
	context: Pick<vscodeTypes.ExtensionContext, 'subscriptions'>
): Promise<void> {
	const extension = host.extensions.getExtension('vscode.typescript-language-features')
	if (!extension) return
	const exports = await extension.activate()
	const api = exports?.getAPI?.(0)
	if (typeof api?.configurePlugin !== 'function') return
	const configure = (): void => {
		api.configurePlugin('lq-editors', {
			tagName: getConfiguredTag((key) => host.workspace.getConfiguration().get<string>(key)),
		})
	}
	context.subscriptions.push(
		host.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration('lq.tagName')) configure()
		})
	)
	configure()
}

export function getConfiguredTag(getConfiguration?: (key: string) => string | undefined): string {
	try {
		const tag = getConfiguration?.('lq.tagName')
		if (typeof tag === 'string' && tag.length > 0) return tag
	} catch {
		// Fall through to the default.
	}
	return 'lq'
}
