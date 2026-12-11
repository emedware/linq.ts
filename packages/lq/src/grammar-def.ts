/**
 * Single-source grammar definition for the `lq` comprehension DSL.
 * The runtime lexer (`parser.ts`), the build plugin (`plugin.ts`), the
 * editor grammars (`grammars.ts`), and the language server (`lq-ls`)
 * must all derive keyword lists from here so they can never drift apart.
 *
 * Rule: add a keyword here, run the emit script, commit the regenerated
 * artifacts — CI (`check:grammars`) fails while artifacts are stale.
 */

export const LQ_VERSION = '0.1.0'

export interface GrammarDef {
	version: string
	/** Clause-opening keywords in query position. */
	clauses: string[]
	/** Contextual keywords valid only inside specific clauses. */
	contextual: string[]
	/** Order directions inside `orderby`. */
	directions: string[]
	/** Placeholder shape `${...}` (documentation for grammar authors). */
	placeholder: string
	/** `linq` expression vocabulary shared by TextMate/Monarch/semantic paths. */
	expressions: ExpressionDef
}

/**
 * The `linq` expression vocabulary: the JS-compatible expression language
 * (`acorn` `ecmaVersion: 2020` fragment surface, see `desugar.ts` +
 * `core/nodes.ts`) that may appear inside `lq` template clauses.
 *
 * Single source of truth: `grammars.ts` derives the TextMate grammar, the
 * Monarch definition, the injection `templateBody`, and the semantic-tokens
 * tokenizer from these lists so highlighting can never drift from what the
 * runtime parses.
 */
export interface ExpressionDef {
	/** Boolean/null literal words. */
	constants: string[]
	/** Number literal shape (regex source). */
	number: string
	/** String literal shapes with escapes (regex source alternation). */
	strings: string
	/**
	 * Comparison/arithmetic/logical/nullish/ternary/unary operators,
	 * longest first so alternations prefer `!=` over `!`, `??` over `?`.
	 */
	operators: string[]
	/**
	 * Callable member names: group aggregates (`count/sum/avg/min/max/where`
	 * on `entries`), string ops, null/empty checks, `DefaultIfEmpty`, and the
	 * cross-provider `Math` surface (`floor/ceil/round/abs`). Anything else
	 * stays a plain property — highlight what we translate.
	 */
	calls: string[]
	/** Object-literal + call punctuation (regex char-class body source). */
	punctuation: string
}

export const EXPRESSION_DEF: ExpressionDef = {
	constants: ['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'],
	number: '\\b\\d+(?:\\.\\d+)?\\b',
	strings: `'(?:[^'\\\\]|\\\\.)*'|"(?:[^"\\\\]|\\\\.)*"|` + '`(?:[^`\\\\]|\\\\.)*`',
	operators: [
		'??',
		'&&',
		'||',
		'===',
		'!==',
		'==',
		'!=',
		'<=',
		'>=',
		'<',
		'>',
		'=',
		'+',
		'-',
		'*',
		'/',
		'%',
		'!',
		'?',
		':',
	],
	calls: [
		'count',
		'sum',
		'avg',
		'min',
		'max',
		'where',
		'toUpperCase',
		'toLowerCase',
		'startsWith',
		'endsWith',
		'contains',
		'includes',
		'has',
		'concat',
		'replace',
		'substring',
		'indexOf',
		'length',
		'trim',
		'DefaultIfEmpty',
		'isEmpty',
		'isNullOrEmpty',
		'isNull',
		'isNotNull',
		'like',
		'floor',
		'ceil',
		'round',
		'abs',
	],
	punctuation: '{}(),:;\\[\\]',
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Longest-first operator alternation (`!=` before `!`, `??` before `?`). */
export function operatorAlternation(): string {
	return EXPRESSION_DEF.operators.map(escapeRegExp).join('|')
}

/** Callable member-name alternation for `.<name>(` shapes. */
export function callAlternation(): string {
	return EXPRESSION_DEF.calls.map(escapeRegExp).join('|')
}

/** Boolean/null literal alternation. */
export function constantAlternation(): string {
	return `\\b(${EXPRESSION_DEF.constants.map(escapeRegExp).join('|')})\\b`
}

/**
 * Negative lookbehind so `u.where` never matches a keyword rule. Mirrors the
 * `prev === '.'` guard in `apps/editors/src/extension.ts` (now derived from
 * here) and the `isIdentChar || '.'` check in `parser.ts matchKeywordAt`.
 * Fixed-width (one char): valid in TextMate/Oniguruma, Monarch/JS, and lookbehind.
 */
export const MEMBER_GUARD = '(?<![.A-Za-z0-9_])'

/** Keyword alternation guarded against member position (`u.where`). */
export function guardedKeywordAlternation(words: readonly string[]): string {
	return `${MEMBER_GUARD}\\b(${words.map(escapeRegExp).join('|')})\\b`
}

export const GRAMMAR_DEF: GrammarDef = {
	version: LQ_VERSION,
	clauses: [
		'from',
		'where',
		'orderby',
		'select',
		'join',
		'group',
		'let',
		'update',
		'delete',
		'insert',
	],
	contextual: ['in', 'on', 'equals', 'by', 'into', 'ascending', 'descending'],
	directions: ['ascending', 'descending'],
	placeholder: '${...}',
	expressions: EXPRESSION_DEF,
}

export const CLAUSE_KEYWORDS: readonly string[] = GRAMMAR_DEF.clauses

export function allKeywords(): string[] {
	return [...GRAMMAR_DEF.clauses, ...GRAMMAR_DEF.contextual]
}
