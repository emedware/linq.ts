/**
 * Runtime-neutral emit helpers for compiled `lq` write templates.
 *
 * Emitted code calls these instead of importing `@linq.ts/lq` at runtime,
 * so fully compiled templates bundle no parser code.
 * Guards mirror the `buildWriteSource` runtime diagnostics exactly.
 */

import type { WriteCommandOptions } from '@linq.ts/core'
import {
	assertReadableQueryable,
	isTable,
	isWriteOnlyQueryable,
	WriteOnlyQueryable,
} from '@linq.ts/core'

/** Reject write-only queryables as write targets (mirrors `failWriteTargetIsCommand` / `failWriteTargetNoBinding`). */
export function assertLqWriteTarget(targetValue: unknown, op: string, targetIdx: number): void {
	if (isWriteOnlyQueryable(targetValue)) {
		throw new Error(
			`lq ${op}: write target \${${targetIdx}} is a write-only queryable — ` +
				`pass a writable engine root (directCrud(provider).from(...)/table(...)/store(...)) instead.`
		)
	}
	if (!isTable(targetValue)) {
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

/** Lazy write command sharing `WriteOnlyQueryable` single-execution semantics. */
export function constructLqEmitWrite<Output>(args: {
	target: {
		executeCommand: (command: never) => Promise<number>
		supportsReturning: () => boolean
		executeCommandReturning: (command: never) => Promise<readonly Output[]>
	}
	command: (
		options: WriteCommandOptions
	) => Record<string, unknown> | Promise<Record<string, unknown>>
	source?: unknown
	pending?: { options: WriteCommandOptions | null }
}): WriteOnlyQueryable<Output> {
	const pending = args.pending ?? { options: null }
	return new WriteOnlyQueryable<Output>(
		{
			runCount: async (): Promise<number> => {
				const options = pending.options ?? {}
				const command = (await args.command(options as WriteCommandOptions)) as never
				return args.target.executeCommand(command)
			},
			runRows: async (): Promise<readonly Output[]> => {
				const options = pending.options ?? {}
				if (!args.target.supportsReturning()) {
					throw new Error(
						`lq write: toArray() is not supported on this target — the provider cannot produce returning row snapshots for this command; use count()/await instead.`
					)
				}
				const command = (await args.command(options as WriteCommandOptions)) as never
				return args.target.executeCommandReturning(command) as unknown as Promise<readonly Output[]>
			},
		},
		{ pendingWriteOptions: pending }
	)
}
