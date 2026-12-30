/**
 * Neutral leaf: shared mutation helpers for memory write plugins.
 *
 * Pure planners/appliers/guards shared by sync + async runners and the
 * `mem-insert`/`mem-update`/`mem-delete`/`mem-merge` leaves. Imports only
 * neutral leaves (`mem-sync` helpers, `cud` types, pure query helpers) —
 * never adapter classes.
 */
import type { Patch, WriteCommand, WriteCommandSource } from './cud'
import { cloneRow, definedPatch, scalarCollectionKind, scalarRowKind } from './mem-sync'
import type { Queryable, SyncQueryable } from './query'
import { publishViewSource } from './view-registry'
import { assertReadableQueryable } from './write-only-common'

export function assertSingle(expected: 'one' | undefined, count: number, op: string): void {
	if (expected !== 'one') return
	if (count === 0) throw new Error(`Expected exactly one row for ${op}, but no rows matched.`)
	if (count > 1) throw new Error(`Expected exactly one row for ${op}, but ${count} rows matched.`)
}

// Patches are normalized by definedPatch. A later field or row can throw even
// after earlier assignments became visible, so track successful writes individually.
export function applyPatches<T extends object>(
	rows: T[] | Set<T>,
	targets: T[],
	patches: Partial<T>[],
	inserts: T[] = []
): void {
	let mutated = false
	try {
		for (const [index, patch] of patches.entries()) {
			for (const key of Object.keys(patch) as (keyof T)[]) {
				targets[index][key] = patch[key] as T[typeof key]
				mutated = true
			}
		}
		for (const insert of inserts) {
			if (rows instanceof Set) rows.add(cloneRow(insert))
			else rows.push(cloneRow(insert))
			mutated = true
		}
	} finally {
		if (mutated) publishViewSource(rows)
	}
}

export function resolvePatch<Entry>(patch: Patch<Entry>, row: Entry): Partial<Entry> {
	if (typeof patch === 'function') return definedPatch(patch(cloneRow(row)))
	return definedPatch(patch)
}
/**
 * Sync edge for source-driven writes: materialize `SyncQueryable.toArray()`
 * or an iterable spread before the target mutates. Async `Queryable` inputs
 * (promise `toArray` without a sync iterator) reject with the same
 * readability/ownership checks as async — never silently treated as rows.
 */
export function materializeMergeSourceSync<Source>(
	source: WriteCommandSource<Source>,
	op = 'mergeFrom'
): Source[] {
	assertReadableQueryable(source, op)
	if (source == null || typeof (source as SyncQueryable<Source>).toArray !== 'function') {
		throw new Error(`${op} source must be a queryable with toArray().`)
	}
	if (isAsyncQueryable(source)) {
		throw new Error(`${op} source must be enumerable before changing the target.`)
	}
	const raw: unknown = (source as SyncQueryable<Source>).toArray()
	if (
		typeof raw === 'string' ||
		raw == null ||
		typeof (raw as Iterable<Source>)[Symbol.iterator] !== 'function'
	) {
		throw new Error(`${op} source must be enumerable before changing the target.`)
	}
	return [...(raw as Iterable<Source>)].map((row) => cloneRow(row as object) as Source)
}

/** Whether `value` is an async queryable (promise `toArray`, no sync iterator). */
export function isAsyncQueryable<Source>(value: unknown): value is Queryable<Source> {
	return (
		value != null &&
		typeof (value as Queryable<Source>).toArray === 'function' &&
		typeof (value as Iterable<Source>)[Symbol.iterator] !== 'function'
	)
}
/** A source-driven delete plan: target indices to remove (each listed once). */
interface DeleteFromPlan {
	/** Target indices to remove, ascending, deduplicated. */
	indices: number[]
}

/**
 * Plan a `deleteFrom`: pair each target row against every source row with the
 * same clone discipline as `planMerge`. Matches are idempotent — a target hit
 * by several source rows (or a source row hitting several targets) is listed
 * once, never rejected. Throws before mutation on non-function matches or
 * match callback errors, so the caller leaves the target untouched.
 */
export function planDeleteFrom<Target extends object, Source>(
	targetSnaps: readonly Target[],
	sourceRows: readonly Source[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>,
	op: 'deleteFrom' | 'delete' = 'deleteFrom'
): DeleteFromPlan {
	if (typeof command.match !== 'function') {
		throw new Error(`${op} match must be a (target, source) predicate.`)
	}
	const match = command.match
	const snapSource = (row: Source): Source => cloneRow(row as object) as Source
	const hits = new Set<number>()
	for (let t = 0; t < targetSnaps.length; t++) {
		const targetSnap = cloneRow(targetSnaps[t])
		for (let s = 0; s < sourceRows.length; s++) {
			if (match(cloneRow(targetSnap), snapSource(sourceRows[s]))) {
				hits.add(t)
				break
			}
		}
	}
	const indices = [...hits].sort((a, b) => a - b)
	if (targetSnaps.length > 0 && indices.length === targetSnaps.length && !command.allowFullTable) {
		throw new Error(
			'Empty match selects the whole table: pass { allowFullTable: true } to confirm.'
		)
	}
	assertSingle(command.expected, indices.length, op)
	return { indices }
}
// __MORE__
/** A merged source row paired with its target index (`-1` = no target match). */
interface MergePlan<Target extends object> {
	sourceIndex: number
	targetIndex: number
	patch: Partial<Target> | null
	insert: Target | null
}

/**
 * Pair each source row with at most one target row and each target row with at
 * most one source row, computing actions on clones. Throws before mutation on
 * duplicate matches or action errors, so the caller can leave the target
 * untouched.
 */
export function planMerge<Target extends object, Source>(
	targetRows: readonly Target[],
	sourceRows: readonly Source[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): MergePlan<Target>[] {
	if (typeof command.match !== 'function') {
		throw new Error('mergeFrom match must be a (target, source) predicate.')
	}
	if (command.whenMatched == null && command.whenNotMatched == null) {
		throw new Error('mergeFrom requires whenMatched and/or whenNotMatched.')
	}
	const match = command.match
	const snapSource = (row: Source): Source => cloneRow(row as object) as Source
	const plan: MergePlan<Target>[] = sourceRows.map((source, sourceIndex) => {
		const sourceSnap = snapSource(source)
		let targetIndex = -1
		for (let t = 0; t < targetRows.length; t++) {
			const hit: boolean = match(cloneRow(targetRows[t]), snapSource(sourceSnap))
			if (!hit) continue
			if (targetIndex !== -1) {
				throw new Error(
					`mergeFrom source row ${sourceIndex} matches multiple target rows; refusing to change the target.`
				)
			}
			targetIndex = t
		}
		if (targetIndex === -1) {
			if (command.whenNotMatched == null) {
				return { sourceIndex, targetIndex, patch: null, insert: null }
			}
			const insert = cloneRow(command.whenNotMatched(snapSource(sourceSnap)))
			return { sourceIndex, targetIndex, patch: null, insert }
		}
		if (command.whenMatched == null) {
			return { sourceIndex, targetIndex, patch: null, insert: null }
		}
		const patch = definedPatch(
			command.whenMatched(cloneRow(targetRows[targetIndex]), snapSource(sourceSnap))
		)
		return { sourceIndex, targetIndex, patch, insert: null }
	})
	const claimed = new Map<number, number>()
	for (const step of plan) {
		if (step.targetIndex === -1) continue
		const prior = claimed.get(step.targetIndex)
		if (prior !== undefined) {
			throw new Error(
				`mergeFrom target row ${step.targetIndex} matches multiple source rows (${prior} and ${step.sourceIndex}); refusing to change the target.`
			)
		}
		claimed.set(step.targetIndex, step.sourceIndex)
	}
	return plan
}
/**
 * Merge pre-materialized source rows into an array target. Matches and
 * actions are fully computed before the array changes, so planning failures
 * leave the array untouched. Updates preserve target order, inserts append
 * in source order, and affected snapshots return in source order.
 */
export function applyArrayMerge<Target extends object, Source>(
	rows: Target[],
	sourceRows: readonly Source[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): readonly Target[] {
	const targetSnaps = rows.map(cloneRow)
	const plan = planMerge(targetSnaps, sourceRows, command)
	return commitMerge(rows, rows, targetSnaps, plan)
}

function commitMerge<T extends object>(
	rows: T[] | Set<T>,
	members: T[],
	snapshots: T[],
	plan: MergePlan<T>[]
): readonly T[] {
	const affected: T[] = []
	const targets: T[] = []
	const patches: Partial<T>[] = []
	const inserts: T[] = []
	for (const { targetIndex, insert, patch } of plan) {
		if (insert !== null) {
			inserts.push(insert)
			affected.push(cloneRow(insert))
		} else if (patch !== null) {
			targets.push(members[targetIndex])
			patches.push(patch)
			affected.push(cloneRow(Object.assign(snapshots[targetIndex], patch)))
		}
	}
	applyPatches(rows, targets, patches, inserts)
	return affected
}
/**
 * Delete a pre-materialized source's hit-set from an array target. The
 * hit-set is fully computed before the array changes, so any match error or
 * guard rejection leaves the array untouched. Removed rows return as
 * independent pre-image clones.
 */
export function applyArrayDeleteFrom<Target extends object, Source>(
	rows: Target[],
	sourceRows: readonly Source[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): readonly Target[] {
	const targetSnaps = rows.map(cloneRow)
	const plan = planDeleteFrom(targetSnaps, sourceRows, command)
	const removed = plan.indices.map((index) => cloneRow(rows[index]))
	for (let k = plan.indices.length - 1; k >= 0; k--) rows.splice(plan.indices[k], 1)
	if (removed.length > 0) publishViewSource(rows)
	return removed
}

/**
 * Merge pre-materialized source rows into a Set target. Works from an
 * ordered snapshot: matched members are patched in place only after the full
 * plan succeeds, inserts are added in source order, and affected snapshots
 * return in source order.
 */
export function applySetMerge<Target extends object, Source>(
	rows: Set<Target>,
	sourceRows: readonly Source[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): readonly Target[] {
	const members = [...rows]
	const memberSnaps = members.map(cloneRow)
	const plan = planMerge(memberSnaps, sourceRows, command)
	return commitMerge(rows, members, memberSnaps, plan)
}
/**
 * Delete a pre-materialized source's hit-set from a Set target. Works from
 * an ordered snapshot: the hit-set is fully computed before any member is
 * removed, so any match error or guard rejection leaves the set untouched.
 */
export function applySetDeleteFrom<Target extends object, Source>(
	rows: Set<Target>,
	sourceRows: readonly Source[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): readonly Target[] {
	const members = [...rows]
	const memberSnaps = members.map(cloneRow)
	const plan = planDeleteFrom(memberSnaps, sourceRows, command)
	const removed = plan.indices.map((index) => cloneRow(members[index]))
	for (const index of plan.indices) rows.delete(members[index])
	if (removed.length > 0) publishViewSource(rows)
	return removed
}

/**
 * Kind-mismatch guard for scalar/object tables. Only fires when one side is
 * scalar: scalar rows into an object table, or object rows into a scalar
 * table. Object-into-object is the status quo (no check). Non-insert
 * commands keep their own guards (`update`/`upsert` patches stay
 * object-shaped; scalar tables reject them via their `Match`/`Patch` types).
 */
export function assertScalarInsertable(
	command: { kind: string; rows: readonly unknown[] },
	target: readonly unknown[] | ReadonlySet<unknown>
): void {
	if (command.kind !== 'insert') return
	const rows = command.rows
	if (rows.length === 0) return
	let rowKind: string | null = null
	let rowIsScalar = true
	for (const row of rows) {
		const k = scalarRowKind(row)
		if (k === null) {
			rowIsScalar = false
			break
		}
		rowKind ??= k
		if (rowKind !== k)
			throw new Error('lq insert: scalar rows must be homogeneous (one primitive kind).')
	}
	const existing: unknown[] =
		target instanceof Set ? [...(target as ReadonlySet<unknown>)] : [...target]
	const existingKind = existing.length > 0 ? scalarCollectionKind(existing) : null
	if (!rowIsScalar && existingKind !== null) {
		throw new Error(
			`lq insert: scalar table accepts only scalar rows (number/string/boolean/bigint), got object; pass records into an object table instead.`
		)
	}
	if (rowIsScalar && existing.length > 0 && existingKind === null) {
		throw new Error(
			'lq insert: scalar rows into an object table — the terminal `select` must be an object literal (`select { … }`) describing the record.'
		)
	}
}
