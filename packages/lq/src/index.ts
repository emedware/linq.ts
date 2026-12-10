/**
 * `@linq.ts/lq` — C#-parity query-comprehension DSL as a tagged template.
 *
 * `lq` is a default-export tag returning a lazy `Queryable` (no new
 * execution path: the template desugars to existing `where`/`select`/
 * `orderBy`/`join`/`groupBy` calls and inherits both providers unchanged).
 *
 * Import boundary: this entry (".") is runtime-neutral and never imports
 * node-only code (`plugin.ts`). The build plugin lives in `./plugin` and
 * the editor grammars in `./grammars`.
 */
import type { Queryable, WriteOnlyQueryable } from '@linq.ts/core'
import { desugar } from './desugar'
import { parseLqBody } from './parser'

export type { WriteCommandOptions } from '@linq.ts/core'
export { writeOptions } from '@linq.ts/core'
export type { LqWriteAnalysis, LqWriteKind } from './desugar'
export { constructLqWrite } from './desugar'
export { GRAMMAR_DEF, LQ_VERSION } from './grammar-def'
export type { ParsedClause, ParsedQuery } from './parser'
export { LqSyntaxError } from './parser'

const NUL = String.fromCharCode(0)

/** Interleave `strings` with NUL markers so each placeholder keeps its index.
 *
 * @param strings - template literal raw strings
 * @returns body with `\0{i}\0` markers where each `${...}` stood
 */
export function interleave(strings: TemplateStringsArray): string {
	let body = strings[0]
	for (let i = 1; i < strings.length; i++) {
		body += `${NUL}${i - 1}${NUL}${strings[i]}`
	}
	return body
}

/** Validate-only entry used by the build plugin (no provider needed).
 *
 * Runs the full `desugar` validation pass with stub values: structural checks
 * (single/carried `from`, `join`/`group` shape, terminal `select`) plus expression
 * checks. Throws the same `lq: clause N (kind) …` error the runtime tag throws.
 *
 * @param strings - template literal raw strings
 * @param valuesLength - how many `${...}` values the template carries
 * @throws {LqSyntaxError} on any structural or expression error
 */
export function validateLqTemplate(strings: TemplateStringsArray, valuesLength: number): void {
	const body = interleave(strings)
	parseLqBody(body, valuesLength)
}

/**
 * Common LQ result across read and write templates (task 4.4).
 *
 * One fixed content-independent signature: read templates lower to lazy
 * ordinary queryables, write templates to lazy write-only command
 * sources. Query methods (`count`/`toArray`/…) stay universally callable;
 * TypeScript's `Awaited` conservatively expresses a query object or numeric
 * write result. The tag NEVER promises `PromiseLike`, never infers the
 * operation kind from template text, and never claims ordinary query await
 * executes — writes alone implement `then` (await-as-count). Lowering never
 * routes a fresh write source through `Promise.resolve`/async assimilation
 * (that would execute it eagerly); only the consumer's own `await` does.
 */
export type LqResult<Output> = Queryable<Output> | WriteOnlyQueryable<Output>

/**
 * `LqTag` — the async `lq` tag signature (the type of the default export).
 *
 * Ambient-global companion to `SyncLqTag` (`./sync-types`): declaring `lq`
 * as a global of this type needs no `@linq.ts/lq` runtime import. The build
 * plugin (`./plugin`, `mode: 'compile'`) erases every language-valid
 * template at build time, so the global never needs a value in bundled
 * output. Language-invalid templates fail the build; explicit runtime use
 * (validate-only consumers) imports the tag value directly — no
 * `globalThis.lq` fallback is needed or provided.
 *
 * Async projects that only need the tag type (no runtime value — compile
 * mode erases every template) use this; async result/option types
 * (`LqResult`, `WriteCommandOptions`) import from the main entry as usual.
 */
export type LqTag = typeof lqTag

function lqTag<Output = unknown>(
	strings: TemplateStringsArray,
	...values: unknown[]
): LqResult<Output> {
	const body = interleave(strings)
	const plan = desugar<Output>(body, values)
	// NB: `plan.run()` returns the source unawaited — routing the fresh
	// write command through `Promise.resolve`/async-return would assimilate
	// (execute) it immediately. Only the caller's own `await` runs it.
	return plan.run() as LqResult<Output>
}

export default lqTag
export { lqTag as lq }
