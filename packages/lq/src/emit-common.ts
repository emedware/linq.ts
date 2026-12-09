/**
 * Runtime-neutral SYNC-SAFE emit helpers for compiled `lq` templates.
 *
 * The guards/readers below mirror the `buildWriteSource` runtime
 * diagnostics exactly, but import only sync-safe core (marker probes and
 * pure functions) — never the async `WriteOnlyQueryable` class. `emit-sync`
 * (sync bundles) imports from here; `emit` (async) re-exports them so the
 * public surface is unchanged.
 */

import type { WriteCommandOptions } from '@linq.ts/core/sync'
import { assertReadableQueryable, isTable, isWriteOnlyQueryable } from '@linq.ts/core/sync'

/**
 * Raw collections auto-wrap: a non-string Array/Set write target becomes a
 * live table via `from` before the table check. Tables pass through.
 * Anything else rejects — no hint strings.
 */
export function autoWrapTarget(targetValue: unknown, from: (source: never) => unknown): unknown {
	if (Array.isArray(targetValue) || targetValue instanceof Set) {
		return from(targetValue as never)
	}
	return targetValue
}

/**
 * Guard-then-wrap for compiled emit: assert the raw target is not a
 * write-only command, then auto-wrap Array/Set into a table before the
 * binding check — so raw `Set` targets behave like the runtime tag
 * (`coerceWriteTarget` parity), not a build-time rejection.
 */
export function wrapLqWriteTarget(
	targetValue: unknown,
	op: string,
	targetIdx: number,
	from: (source: never) => unknown
): unknown {
	if (isWriteOnlyQueryable(targetValue)) {
		throw new Error(
			`lq ${op}: write target \${${targetIdx}} is a write-only queryable — ` +
				`pass a writable engine root (directCrud(provider).from(...)/table(...)/store(...)) instead.`
		)
	}
	const wrapped = autoWrapTarget(targetValue, from)
	assertLqWriteTarget(wrapped, op, targetIdx)
	return wrapped
}

/** Reject write-only queryables as write targets (mirrors `failWriteTargetIsCommand`). */
export function assertLqWriteTarget(targetValue: unknown, op: string, targetIdx: number): void {
	if (isWriteOnlyQueryable(targetValue)) {
		throw new Error(
			`lq ${op}: write target \${${targetIdx}} is a write-only queryable — ` +
				`pass a writable engine root (directCrud(provider).from(...)/table(...)/store(...)) instead.`
		)
	}
	const target = isTable(targetValue) ? targetValue : null
	if (target === null) {
		const got = gotLqValueLabel(targetValue)
		throw new Error(
			`lq ${op}: write target \${${targetIdx}} must be a writable engine root with a write-target binding (got ${got}); ` +
				`compose it via directCrud(provider).from(...)/table(...)/store(...).`
		)
	}
}

/** Reject write-only queryables as read sources (mirrors `assertReadableQueryable`). */
export function assertLqReadableSource(source: unknown, op: string, _label = 'source'): void {
	assertReadableQueryable(source, `lq ${op}`)
}

/**
 * Shared `got <kind>` label for emit diagnostics: `null`, `Array`,
 * `Array(n)`, constructor name, or `typeof`. One helper instead of three
 * inline chains, with byte-identical labels.
 */
export function gotLqValueLabel(value: unknown, withLength: true): string
export function gotLqValueLabel(value: unknown, withLength?: false): string
export function gotLqValueLabel(value: unknown, withLength = false): string {
	if (value === null) return 'null'
	if (Array.isArray(value)) return withLength ? `Array(${(value as unknown[]).length})` : 'Array'
	if (typeof value === 'object') return (value as object).constructor?.name ?? 'object'
	return typeof value
}

/**
 * Materialize an insertion/merge source once for compiled writes.
 * Accepts iterables and `toArray()` queryables; mirrors `readLqInsertSource`'s
 * source-kind diagnostics without parsing.
 */
export function readLqEmitSource(sourceValue: unknown, op: string, sourceIdx: number): unknown[] {
	assertLqReadableSource(sourceValue, op, `insertion source \${${sourceIdx}}`)
	if (sourceValue != null && typeof (sourceValue as { toArray?: unknown }).toArray === 'function') {
		return (sourceValue as { toArray: () => unknown[] }).toArray() as unknown[]
	}
	if (
		sourceValue != null &&
		typeof (sourceValue as Iterable<unknown>)[Symbol.iterator] === 'function' &&
		typeof sourceValue !== 'string'
	) {
		return [...(sourceValue as Iterable<unknown>)]
	}
	const got = gotLqValueLabel(sourceValue, true)
	throw new Error(
		`lq ${op}: insertion source \${${sourceIdx}} must be Entry[] | SubQueryable | Queryable (got ${got})`
	)
}

/** Whole-table guard for predicate-free update/delete (mirrors `buildWriteSource`). */
export function assertLqWriteScope(
	op: string,
	hasFilter: boolean,
	options: { allowFullTable?: boolean } | null
): void {
	if ((op === 'update' || op === 'delete') && !hasFilter && options?.allowFullTable !== true) {
		throw new Error(
			'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
		)
	}
}

/** Single-evaluation merge/deleteFrom source read for compiled writes.
 * Mirrors `toMergeSource`: queryables pass through (their `toArray` runs
 * once at dispatch); plain iterables become rows the provider wraps via
 * `coreFrom`. Mirrors its source-kind diagnostics. */
export function readLqEmitMergeSource<Source>(
	sourceValue: unknown,
	op: string,
	sourceIdx: number,
	wrapRows: (rows: Source[]) => unknown
): { passthrough: unknown } {
	assertReadableQueryable(sourceValue, `lq ${op}`)
	if (sourceValue != null && typeof (sourceValue as { toArray?: unknown }).toArray === 'function') {
		return { passthrough: sourceValue }
	}
	if (
		sourceValue != null &&
		typeof (sourceValue as Iterable<Source>)[Symbol.iterator] === 'function' &&
		typeof sourceValue !== 'string'
	) {
		return { passthrough: wrapRows([...(sourceValue as Iterable<Source>)]) }
	}
	const got = gotLqValueLabel(sourceValue, true)
	throw new Error(
		`lq ${op}: source \${${sourceIdx}} must be Entry[] | SubQueryable | Queryable (got ${got})`
	)
}

export type { WriteCommandOptions }
