/**
 * CodeMirror `StreamLanguage` for the lq DSL, derived from the single-source
 * `expressionRules()` in `@linq.ts/lq/grammars` (itself derived from
 * `grammar-def.ts`). Order-preserving conversion: every rule name maps to a
 * token, so highlighting can never drift from the parser.
 *
 * Client-only: imported dynamically behind `typeof window`/`onMount`.
 */
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import type { GrammarRule } from '@linq.ts/lq/grammars'

/** Token names understood by CodeMirror's default highlighting. */
const TOKEN_BY_RULE: Record<string, string> = {
	string: 'string',
	placeholder: 'variableName.special',
	call: 'function',
	clause: 'keyword',
	contextual: 'keyword',
	member: 'propertyName',
	constant: 'bool',
	number: 'number',
	operator: 'operator',
	punctuation: 'punctuation',
}

export function tokenForRule(ruleName: string): string {
	return TOKEN_BY_RULE[ruleName] ?? 'meta'
}

export interface LqLanguageConfig {
	rules: GrammarRule[]
}

/** Build the lq `StreamLanguage` from one ordered rule list. */
export function defineLqLanguage(rules: GrammarRule[]) {
	const compiled = rules.map((rule) => ({
		rule,
		token: tokenForRule(rule.name),
		re: new RegExp(`^(?:${rule.match})`),
	}))
	return StreamLanguage.define({
		token(stream, _state) {
			if (stream.eatSpace()) return null
			for (const { re, token } of compiled) {
				const m = re.exec(stream.string.slice(stream.pos))
				if (m && m[0].length > 0) {
					stream.pos += m[0].length
					return token
				}
			}
			stream.next()
			return null
		},
	})
}

/**
 * Shared palette for both playground editors, in both themes.
 *
 * CodeMirror's default highlight style is light-biased (dark saturated
 * colors), so on a dark daisyUI background colored tokens go muddy while
 * unstyled identifiers stay full-contrast. These dual palettes keep every
 * token family readable on both backgrounds — light uses saturated hues,
 * dark uses their brightened counterparts at the same semantic slot.
 */
const LIGHT_COLORS = {
	keyword: '#7c3aed',
	variableSpecial: '#b45309',
	function: '#1d4ed8',
	propertyName: '#0e7490',
	bool: '#be123c',
	string: '#15803d',
	number: '#c2410c',
	operator: '#64748b',
	punctuation: '#64748b',
	comment: '#94a3b8',
	content: '#1e293b',
}

const DARK_COLORS = {
	keyword: '#c4b5fd',
	variableSpecial: '#fbbf24',
	function: '#93c5fd',
	propertyName: '#67e8f9',
	bool: '#fda4af',
	string: '#86efac',
	number: '#fdba74',
	operator: '#94a3b8',
	punctuation: '#94a3b8',
	comment: '#64748b',
	content: '#e2e8f0',
}

/** Highlight style covering every tag the playground languages emit. */
export function playgroundHighlightStyle(dark: boolean): HighlightStyle {
	const c = dark ? DARK_COLORS : LIGHT_COLORS
	return HighlightStyle.define([
		{ tag: t.keyword, color: c.keyword, fontWeight: '600' },
		{ tag: t.controlKeyword, color: c.keyword, fontWeight: '600' },
		{ tag: t.variableName, color: c.content },
		{ tag: t.special(t.variableName), color: c.variableSpecial, fontWeight: '600' },
		{ tag: t.function(t.variableName), color: c.function },
		{ tag: t.function(t.name), color: c.function },
		{ tag: t.propertyName, color: c.propertyName },
		{ tag: t.bool, color: c.bool },
		{ tag: t.string, color: c.string },
		{ tag: t.number, color: c.number },
		{ tag: t.operator, color: c.operator },
		{ tag: t.operatorKeyword, color: c.keyword },
		{ tag: t.punctuation, color: c.punctuation },
		{ tag: t.brace, color: c.punctuation },
		{ tag: t.bracket, color: c.punctuation },
		{ tag: t.comment, color: c.comment, fontStyle: 'italic' },
		{ tag: t.typeName, color: c.function },
	])
}

/** Base editor chrome (gutters, cursor, selection, active line). */
function playgroundBaseTheme(dark: boolean): Extension {
	return EditorView.theme(
		{
			'&': {
				backgroundColor: 'transparent',
				color: dark ? DARK_COLORS.content : LIGHT_COLORS.content,
				fontSize: '0.85rem',
			},
			'.cm-content': { caretColor: dark ? '#e2e8f0' : '#1e293b' },
			'&.cm-focused': { outline: 'none' },
			'.cm-gutters': {
				backgroundColor: 'transparent',
				color: dark ? '#64748b' : '#94a3b8',
				border: 'none',
			},
			'.cm-activeLineGutter': { backgroundColor: 'transparent' },
			'.cm-activeLine': {
				backgroundColor: dark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(100, 116, 139, 0.10)',
			},
			'.cm-selectionMatch': {
				backgroundColor: dark ? 'rgba(196, 181, 253, 0.25)' : 'rgba(124, 58, 237, 0.15)',
			},
			'&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
				backgroundColor: dark ? 'rgba(147, 197, 253, 0.25)' : 'rgba(29, 78, 216, 0.18)',
			},
			'.cm-cursor': { borderLeftColor: dark ? '#e2e8f0' : '#1e293b' },
		},
		{ dark }
	)
}

/** Full theme-aware extension set for a playground editor. */
export function playgroundTheme(dark: boolean): Extension[] {
	return [playgroundBaseTheme(dark), syntaxHighlighting(playgroundHighlightStyle(dark))]
}

/** Rule names the conversion must cover — one test asserts each maps. */
export const LQ_RULE_NAMES = [
	'string',
	'placeholder',
	'call',
	'clause',
	'contextual',
	'member',
	'constant',
	'number',
	'operator',
	'punctuation',
] as const
