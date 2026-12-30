/**
 * `mem-merge` leaf: upsert/mergeFrom/deleteFrom runners.
 *
 * Source materialization is staged before the target mutates; matches and
 * actions are fully computed first. Sync runners use the sync
 * materialization edge (async sources reject); async runners await the
 * shared async materializer. Private shared helpers never enable public
 * insert/update/delete capabilities.
 */
import type { WriteCommand, WriteCommandSource } from './cud'
import {
	applyArrayDeleteFrom,
	applyArrayMerge,
	applyPatches,
	applySetDeleteFrom,
	applySetMerge,
	assertSingle,
	isAsyncQueryable,
	materializeMergeSourceSync,
	resolvePatch,
} from './mem-mutate-common'
import type { MemHandle } from './mem-sync'
import { cloneRow, toArrayPredicate } from './mem-sync'
import type { SyncQueryable } from './query'
import { publishViewSource } from './view-registry'
import { assertReadableQueryable } from './write-only-common'

/**
 * Materialize a merge/deleteFrom source once, before the target mutates.
 * Async mirror of `materializeMergeSourceSync` for `Queryable` (promise
 * `toArray`) sources. Throws on claimed-async roots — they have no sync
 * iterator, so the shared appliers could never stage them truthfully.
 */
export async function materializeMergeSourceAsync<Source>(
	source: WriteCommandSource<Source>,
	op = 'mergeFrom'
): Promise<Source[]> {
	assertReadableQueryable(source, op)
	if (source == null || typeof (source as { toArray?: unknown }).toArray !== 'function') {
		throw new Error(`${op} source must be a queryable with toArray().`)
	}
	const sync = (source as unknown as { syncQueryable?: SyncQueryable<Source> }).syncQueryable
	const raw: unknown =
		sync !== undefined
			? sync.toArray()
			: await (source as { toArray(): Promise<unknown> }).toArray()
	if (
		typeof raw === 'string' ||
		raw == null ||
		typeof (raw as Iterable<Source>)[Symbol.iterator] !== 'function'
	) {
		throw new Error(`${op} source must be enumerable before changing the target.`)
	}
	return [...(raw as Iterable<Source>)].map((row) => cloneRow(row as object) as Source)
}

export function runArrayUpsert<Target extends object>(
	rows: Target[],
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'upsert' }>
): readonly Target[] {
	const predicate = toArrayPredicate(command.match)
	const indices: number[] = []
	rows.forEach((row, index) => {
		if (predicate(row)) indices.push(index)
	})
	if (indices.length > 0) {
		const patches = indices.map((index) => resolvePatch(command.patch, rows[index]))
		applyPatches(
			rows,
			indices.map((index) => rows[index]),
			patches
		)
		return indices.map((index) => cloneRow(rows[index]))
	}
	const stored = cloneRow(command.insert)
	rows.push(stored)
	publishViewSource(rows)
	return [cloneRow(stored)]
}

export function runSetUpsert<Target extends object>(
	rows: Set<Target>,
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'upsert' }>
): readonly Target[] {
	const predicate = toArrayPredicate(command.match)
	const matched: Target[] = []
	for (const row of rows) {
		if (predicate(row)) matched.push(row)
	}
	if (matched.length > 0) {
		const patches = matched.map((row) => resolvePatch(command.patch, row))
		applyPatches(rows, matched, patches)
		return matched.map(cloneRow)
	}
	const stored = cloneRow(command.insert)
	rows.add(stored)
	publishViewSource(rows)
	return [cloneRow(stored)]
}

export function runDirectUpsert<Target extends object>(
	target: MemHandle<Target>,
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'upsert' }>
): readonly Target[] {
	if (target instanceof Set) return runSetUpsert(target, command)
	return runArrayUpsert(target as Target[], command)
}

/** Sync merge: same shared apply as async, with the sync materialization edge. */
export function runArrayMergeSync<Target extends object, Source>(
	rows: Target[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): readonly Target[] {
	const sourceRows = materializeMergeSourceSync(command.source)
	return applyArrayMerge(rows, sourceRows, command)
}

/** Sync deleteFrom: same shared apply as async, with the sync materialization edge. */
export function runArrayDeleteFromSync<Target extends object, Source>(
	rows: Target[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): readonly Target[] {
	const sourceRows = materializeMergeSourceSync(command.source, 'deleteFrom')
	return applyArrayDeleteFrom(rows, sourceRows, command)
}

/** Sync Set merge: same shared apply as async, with the sync materialization edge. */
export function runSetMergeSync<Target extends object, Source>(
	rows: Set<Target>,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): readonly Target[] {
	const sourceRows = materializeMergeSourceSync(command.source)
	return applySetMerge(rows, sourceRows, command)
}

/** Sync Set deleteFrom: same shared apply as async, with the sync materialization edge. */
export function runSetDeleteFromSync<Target extends object, Source>(
	rows: Set<Target>,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): readonly Target[] {
	const sourceRows = materializeMergeSourceSync(command.source, 'deleteFrom')
	return applySetDeleteFrom(rows, sourceRows, command)
}

/** Sync merge/deleteFrom dispatch over the sync materialization edge. */
export function runDirectMergeSync<Target extends object, Source>(
	target: MemHandle<Target>,
	command: WriteCommand<Target, Source>
): readonly Target[] {
	if (command.kind === 'upsert') return runDirectUpsert(target, command as never)
	if (command.kind === 'mergeFrom') {
		return target instanceof Set
			? runSetMergeSync(target, command as never)
			: runArrayMergeSync(target as Target[], command as never)
	}
	// deleteFrom
	return target instanceof Set
		? runSetDeleteFromSync(target, command as never)
		: runArrayDeleteFromSync(target as Target[], command as never)
}

/**
 * Shared async merge/deleteFrom runners: single materialization, then the
 * shared apply (same clone discipline as sync). Only reachable through the
 * `write-async:*` slots — sync bundles that never import the umbrella keep
 * no reference to these functions, so bundlers drop them.
 */
export async function runArrayMergeAsync<Target extends object, Source>(
	rows: Target[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): Promise<readonly Target[]> {
	const sourceRows = await materializeMergeSourceAsync(command.source)
	return applyArrayMerge(rows as object[], sourceRows, command as never) as readonly Target[]
}

export async function runArrayDeleteFromAsync<Target extends object, Source>(
	rows: Target[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): Promise<readonly Target[]> {
	const sourceRows = await materializeMergeSourceAsync(command.source, 'deleteFrom')
	return applyArrayDeleteFrom(rows as object[], sourceRows, command as never) as readonly Target[]
}

export async function runSetMergeAsync<Target extends object, Source>(
	rows: Set<Target>,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): Promise<readonly Target[]> {
	const sourceRows = await materializeMergeSourceAsync(command.source)
	return applySetMerge(rows as Set<object>, sourceRows, command as never) as readonly Target[]
}

export async function runSetDeleteFromAsync<Target extends object, Source>(
	rows: Set<Target>,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): Promise<readonly Target[]> {
	const sourceRows = await materializeMergeSourceAsync(command.source, 'deleteFrom')
	return applySetDeleteFrom(rows as Set<object>, sourceRows, command as never) as readonly Target[]
}

export { assertSingle, isAsyncQueryable }
