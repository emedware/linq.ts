import type {
	Match,
	Patch,
	Transaction,
	WriteCommand,
	WriteCommandSource,
	WriteTarget,
} from './cud'
import { AExecutor, guardScopedQuery } from './cud'
import { DirectQueryable, empty, MemQueryable, range, repeat, setDefaultMemOwner } from './mem-linq'
import type { IterableRoot, Predicate, Queryable, SyncQueryable } from './query'
import { assertIterableRoot, stableKey } from './query'
import { AStore } from './store'
import { AQueryTable, ATable } from './table'
import { assertReadableQueryable } from './write-only'

/** Clone a row so stored, staged, and returned snapshots never alias each other. */
function cloneRow<Entry extends object>(row: Entry): Entry {
	const sc = (globalThis as { structuredClone?: <T>(value: T) => T }).structuredClone
	if (typeof sc === 'function') return sc(row)
	return JSON.parse(JSON.stringify(row)) as Entry
}

/** Partial-object match: `undefined` ignored, `null` matches only null, else stableKey equality. */
function matchesPartial<Entry extends object>(row: Entry, example: Partial<Entry>): boolean {
	for (const [key, wanted] of Object.entries(example)) {
		if (wanted === undefined) continue
		const actual = (row as Record<string, unknown>)[key]
		if (wanted === null) {
			if (actual !== null) return false
			continue
		}
		if (stableKey(actual) !== stableKey(wanted)) return false
	}
	return true
}

function toArrayPredicate<Entry extends object>(match: Match<Entry>): (row: Entry) => boolean {
	if (typeof match === 'function') return (row: Entry) => match(cloneRow(row))
	return (row: Entry) => matchesPartial(row, match)
}

/** Drop `undefined` patch fields so they never overwrite existing values. */
function definedPatch<Entry extends object>(patch: Partial<Entry>): Partial<Entry> {
	const out: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(patch)) {
		if (value !== undefined) out[key] = value
	}
	return out as Partial<Entry>
}

function assertSingle(expected: 'one' | undefined, count: number, op: string): void {
	if (expected !== 'one') return
	if (count === 0) throw new Error(`Expected exactly one row for ${op}, but no rows matched.`)
	if (count > 1) throw new Error(`Expected exactly one row for ${op}, but ${count} rows matched.`)
}

function resolvePatch<Entry extends object>(patch: Patch<Entry>, row: Entry): Partial<Entry> {
	if (typeof patch === 'function') return definedPatch(patch(cloneRow(row)))
	return definedPatch(patch)
}

/**
 * Materialize a merge/deleteFrom source once, before the target mutates. Accepts any
 * enumerable queryable (memory roots, derived views, other providers'
 * sync sources, or async sources resolved via `toArray`); anything else is
 * rejected before the target changes.
 */
async function materializeMergeSource<Source>(
	source: WriteCommandSource<Source>,
	op = 'mergeFrom'
): Promise<Source[]> {
	assertReadableQueryable(source, op)
	if (source == null || typeof (source as Queryable<Source>).toArray !== 'function') {
		throw new Error(`${op} source must be a queryable with toArray().`)
	}
	const sync = (source as unknown as { syncQueryable?: SyncQueryable<Source> }).syncQueryable
	const raw: unknown =
		sync !== undefined ? sync.toArray() : await (source as Queryable<Source>).toArray()
	if (
		typeof raw === 'string' ||
		raw == null ||
		typeof (raw as Iterable<Source>)[Symbol.iterator] !== 'function'
	) {
		throw new Error(`${op} source must be enumerable before changing the target.`)
	}
	return [...(raw as Iterable<Source>)].map((row) => cloneRow(row as object) as Source)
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
function isAsyncQueryable<Source>(value: unknown): value is Queryable<Source> {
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
function planDeleteFrom<Target extends object, Source>(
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
function planMerge<Target extends object, Source>(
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
 * In-place command runner over `rows` (live collection or staged copy).
 * Matches and function patches are computed before any mutation, so callback
 * errors and `expected: 'one'` rejections leave the collection untouched.
 * Always returns the affected snapshots; callers derive the count via `.length`.
 */
function runArrayDirect<Target extends object, Source>(
	rows: Target[],
	command: WriteCommand<Target, Source>
): Promise<readonly Target[]> | readonly Target[] {
	switch (command.kind) {
		case 'insert': {
			assertScalarInsertable(command, rows)
			const stored = command.rows.map(cloneRow)
			rows.push(...stored)
			return stored.map(cloneRow)
		}
		case 'update': {
			const predicate = toArrayPredicate(command.match)
			const indices: number[] = []
			rows.forEach((row, index) => {
				if (predicate(row)) indices.push(index)
			})
			assertSingle(command.expected, indices.length, 'update')
			const patches = indices.map((index) => resolvePatch(command.patch, rows[index]))
			indices.forEach((rowIndex, k) => {
				Object.assign(rows[rowIndex], patches[k])
			})
			return indices.map((index) => cloneRow(rows[index]))
		}
		case 'delete': {
			const predicate = toArrayPredicate(command.match)
			const indices: number[] = []
			rows.forEach((row, index) => {
				if (predicate(row)) indices.push(index)
			})
			assertSingle(command.expected, indices.length, 'delete')
			const removed = indices.map((index) => cloneRow(rows[index]))
			for (let k = indices.length - 1; k >= 0; k--) rows.splice(indices[k], 1)
			return removed
		}
		case 'upsert': {
			const predicate = toArrayPredicate(command.match)
			const indices: number[] = []
			rows.forEach((row, index) => {
				if (predicate(row)) indices.push(index)
			})
			if (indices.length > 0) {
				const patches = indices.map((index) => resolvePatch(command.patch, rows[index]))
				indices.forEach((rowIndex, k) => {
					Object.assign(rows[rowIndex], patches[k])
				})
				return indices.map((index) => cloneRow(rows[index]))
			}
			const stored = cloneRow(command.insert)
			rows.push(stored)
			return [cloneRow(stored)]
		}
		case 'mergeFrom': {
			return runArrayMerge(rows, command)
		}
		case 'deleteFrom': {
			return runArrayDeleteFrom(rows, command)
		}
	}
}

/**
 * Merge pre-materialized source rows into an array target. Matches and
 * actions are fully computed before the array changes, so any failure
 * leaves the array untouched. Updates preserve target order, inserts append
 * in source order, and affected snapshots return in source order.
 */
function applyArrayMerge<Target extends object, Source>(
	rows: Target[],
	sourceRows: readonly Source[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): readonly Target[] {
	const targetSnaps = rows.map(cloneRow)
	const plan = planMerge(targetSnaps, sourceRows, command)
	const affected: Target[] = []
	for (const step of plan) {
		if (step.targetIndex === -1) {
			if (step.insert !== null) affected.push(cloneRow(step.insert))
			continue
		}
		if (step.patch !== null) {
			Object.assign(targetSnaps[step.targetIndex], step.patch)
			affected.push(cloneRow(targetSnaps[step.targetIndex]))
		}
	}
	for (const step of plan) {
		if (step.targetIndex !== -1 && step.patch !== null) {
			Object.assign(rows[step.targetIndex], step.patch)
		}
	}
	for (const step of plan) {
		if (step.targetIndex === -1 && step.insert !== null) rows.push(cloneRow(step.insert))
	}
	return affected.map(cloneRow)
}

/**
 * Delete a pre-materialized source's hit-set from an array target. The
 * hit-set is fully computed before the array changes, so any match error or
 * guard rejection leaves the array untouched. Removed rows return as
 * independent pre-image clones.
 */
function applyArrayDeleteFrom<Target extends object, Source>(
	rows: Target[],
	sourceRows: readonly Source[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): readonly Target[] {
	const targetSnaps = rows.map(cloneRow)
	const plan = planDeleteFrom(targetSnaps, sourceRows, command)
	const removed = plan.indices.map((index) => cloneRow(rows[index]))
	for (let k = plan.indices.length - 1; k >= 0; k--) rows.splice(plan.indices[k], 1)
	return removed
}

/**
 * Merge a materialized source into an array target. The source is read once
 * before any mutation; matches and actions are fully computed before the
 * array changes, so any failure leaves the array untouched.
 */
async function runArrayMerge<Target extends object, Source>(
	rows: Target[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): Promise<readonly Target[]> {
	const sourceRows = await materializeMergeSource(command.source)
	return applyArrayMerge(rows, sourceRows, command)
}

/**
 * Sync merge: same shared apply as async, with the sync materialization edge.
 */
export function runArrayMergeSync<Target extends object, Source>(
	rows: Target[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): readonly Target[] {
	const sourceRows = materializeMergeSourceSync(command.source)
	return applyArrayMerge(rows, sourceRows, command)
}

/**
 * Delete a materialized source's hit-set from an array target. The source is
 * read once before any mutation; the hit-set is fully computed before the
 * array changes, so any match error or guard rejection leaves the array
 * untouched. Removed rows return as independent pre-image clones.
 */
async function runArrayDeleteFrom<Target extends object, Source>(
	rows: Target[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): Promise<readonly Target[]> {
	const sourceRows = await materializeMergeSource(command.source, 'deleteFrom')
	return applyArrayDeleteFrom(rows, sourceRows, command)
}

/**
 * Sync deleteFrom: same shared apply as async, with the sync materialization edge.
 */
export function runArrayDeleteFromSync<Target extends object, Source>(
	rows: Target[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): readonly Target[] {
	const sourceRows = materializeMergeSourceSync(command.source, 'deleteFrom')
	return applyArrayDeleteFrom(rows, sourceRows, command)
}

/** Set-native command runner: mutates the live `Set` directly, no array round-trip. */
function runSetDirect<Target extends object, Source>(
	rows: Set<Target>,
	command: WriteCommand<Target, Source>
): Promise<readonly Target[]> | readonly Target[] {
	const scan = (match: Match<Target>): Target[] => {
		const predicate = toArrayPredicate(match)
		const matched: Target[] = []
		for (const row of rows) {
			if (predicate(row)) matched.push(row)
		}
		return matched
	}
	switch (command.kind) {
		case 'insert': {
			assertScalarInsertable(command, rows)
			const stored = command.rows.map(cloneRow)
			for (const row of stored) rows.add(row)
			return stored.map(cloneRow)
		}
		case 'update': {
			const matched = scan(command.match)
			assertSingle(command.expected, matched.length, 'update')
			const patches = matched.map((row) => resolvePatch(command.patch, row))
			matched.forEach((row, k) => {
				Object.assign(row, patches[k])
			})
			return matched.map(cloneRow)
		}
		case 'delete': {
			const matched = scan(command.match)
			assertSingle(command.expected, matched.length, 'delete')
			const removed = matched.map(cloneRow)
			for (const row of matched) rows.delete(row)
			return removed
		}
		case 'upsert': {
			const matched = scan(command.match)
			if (matched.length > 0) {
				const patches = matched.map((row) => resolvePatch(command.patch, row))
				matched.forEach((row, k) => {
					Object.assign(row, patches[k])
				})
				return matched.map(cloneRow)
			}
			const stored = cloneRow(command.insert)
			rows.add(stored)
			return [cloneRow(stored)]
		}
		case 'mergeFrom': {
			return runSetMerge(rows, command)
		}
		case 'deleteFrom': {
			return runSetDeleteFrom(rows, command)
		}
	}
}

/**
 * Merge pre-materialized source rows into a Set target. Works from an
 * ordered snapshot: matched members are patched in place only after the full
 * plan succeeds, inserts are added in source order, and affected snapshots
 * return in source order.
 */
function applySetMerge<Target extends object, Source>(
	rows: Set<Target>,
	sourceRows: readonly Source[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): readonly Target[] {
	const members = [...rows]
	const memberSnaps = members.map(cloneRow)
	const plan = planMerge(memberSnaps, sourceRows, command)
	const affected: Target[] = []
	for (const step of plan) {
		if (step.targetIndex === -1) {
			if (step.insert !== null) affected.push(cloneRow(step.insert))
			continue
		}
		if (step.patch !== null) {
			Object.assign(memberSnaps[step.targetIndex], step.patch)
			affected.push(cloneRow(memberSnaps[step.targetIndex]))
		}
	}
	members.forEach((member, index) => {
		Object.assign(member, memberSnaps[index])
	})
	for (const step of plan) {
		if (step.targetIndex === -1 && step.insert !== null) rows.add(cloneRow(step.insert))
	}
	return affected.map(cloneRow)
}

/**
 * Delete a pre-materialized source's hit-set from a Set target. Works from
 * an ordered snapshot: the hit-set is fully computed before any member is
 * removed, so any match error or guard rejection leaves the set untouched.
 */
function applySetDeleteFrom<Target extends object, Source>(
	rows: Set<Target>,
	sourceRows: readonly Source[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): readonly Target[] {
	const members = [...rows]
	const memberSnaps = members.map(cloneRow)
	const plan = planDeleteFrom(memberSnaps, sourceRows, command)
	const removed = plan.indices.map((index) => cloneRow(members[index]))
	for (const index of plan.indices) rows.delete(members[index])
	return removed
}

/**
 * Merge a materialized source into a Set target. Works from an ordered
 * snapshot: matched members are patched in place only after the full plan
 * succeeds, inserts are added in source order, and affected snapshots return
 * in source order.
 */
async function runSetMerge<Target extends object, Source>(
	rows: Set<Target>,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): Promise<readonly Target[]> {
	const sourceRows = await materializeMergeSource(command.source)
	return applySetMerge(rows, sourceRows, command)
}

/** Sync Set merge: same shared apply as async, with the sync materialization edge. */
export function runSetMergeSync<Target extends object, Source>(
	rows: Set<Target>,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): readonly Target[] {
	const sourceRows = materializeMergeSourceSync(command.source)
	return applySetMerge(rows, sourceRows, command)
}

/**
 * Delete a materialized source's hit-set from a Set target. Works from an
 * ordered snapshot: the hit-set is fully computed before any member is
 * removed, so any match error or guard rejection leaves the set untouched.
 */
async function runSetDeleteFrom<Target extends object, Source>(
	rows: Set<Target>,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): Promise<readonly Target[]> {
	const sourceRows = await materializeMergeSource(command.source, 'deleteFrom')
	return applySetDeleteFrom(rows, sourceRows, command)
}

/** Sync Set deleteFrom: same shared apply as async, with the sync materialization edge. */
export function runSetDeleteFromSync<Target extends object, Source>(
	rows: Set<Target>,
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
): readonly Target[] {
	const sourceRows = materializeMergeSourceSync(command.source, 'deleteFrom')
	return applySetDeleteFrom(rows, sourceRows, command)
}

/** Backing collection for a writable memory root: a live array or `Set`.
 * `runDirect` dispatches to the array or Set runner based on which one this is.
 */
export type MemHandle<Entry = unknown> = Entry[] | Set<Entry>
/**
 * Runtime probe for a writable object collection: a live `Array`/`Set` whose
 * every row is a non-null object. Empty collections count as writable — with
 * no rows the writable vs read-only distinction is unobservable, and the
 * extra runtime capability on a primitive-typed empty root is safe (the type
 * still hides verbs on derived views). Early-exits on the first primitive row instead
 * of copying the collection (`Array.from(...).every(...)` would be O(n) alloc).
 */
function isObjectCollection(source: unknown): source is MemHandle<object> {
	if (Array.isArray(source)) {
		for (const row of source) if (typeof row !== 'object' || row === null) return false
		return true
	}
	if (source instanceof Set) {
		for (const row of source) if (typeof row !== 'object' || row === null) return false
		return true
	}
	return false
}

/** Scalar-table kinds: one primitive kind per collection (mixed stays read-only). */
type ScalarKind = 'number' | 'string' | 'boolean' | 'bigint'

/**
 * Runtime probe for a writable scalar collection: a live `Array`/`Set`
 * whose rows are all primitives of a single kind. `null`/`undefined`/
 * objects/mixed kinds stay read-only. Empty: kind unknown — routing falls
 * back to the object-table path (status quo); table-ness sticks at creation,
 * so a drained scalar table keeps the scalar kind it was born with.
 */
export function scalarCollectionKind(source: unknown): ScalarKind | null {
	const rows = Array.isArray(source) || source instanceof Set ? (source as Iterable<unknown>) : null
	if (rows === null) return null
	let kind: ScalarKind | null = null
	for (const row of rows) {
		const t = typeof row
		if (t !== 'number' && t !== 'string' && t !== 'boolean' && t !== 'bigint') return null
		if (kind === null) kind = t
		else if (kind !== t) return null
	}
	return kind
}
/** Scalar `Set` membership probe for scalar-table execution. */
function scalarRowKind(row: unknown): 'number' | 'string' | 'boolean' | 'bigint' | null {
	const t = typeof row
	return t === 'number' || t === 'string' || t === 'boolean' || t === 'bigint' ? t : null
}

/**
 * Kind-mismatch guard for scalar/object tables. Only fires when one side is
 * scalar: scalar rows into an object table, or object rows into a scalar
 * table. Object-into-object is the status quo (no check). Non-insert
 * commands keep their own guards (`update`/`upsert` patches stay
 * object-shaped; scalar tables reject them via their `Match`/`Patch` types).
 */
function assertScalarInsertable(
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

/** Dispatch to the array or Set runner based on the backing collection. */
function runDirect<Target extends object, Source>(
	target: MemHandle<Target>,
	command: WriteCommand<Target, Source>
): Promise<readonly Target[]> | readonly Target[] {
	if (target instanceof Set) return runSetDirect(target, command)
	return runArrayDirect(target, command)
}

/**
 * Sync dispatch over the same runners as async (no duplicated matching,
 * patch, clone, plan, or guard logic): `mergeFrom`/`deleteFrom` use the
 * sync materialization edge; all other commands already run synchronously.
 */
export function runDirectSync<Target extends object, Source>(
	target: MemHandle<Target>,
	command: WriteCommand<Target, Source>
): readonly Target[] {
	if (command.kind === 'mergeFrom') {
		return target instanceof Set
			? runSetMergeSync(
					target,
					command as Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
				)
			: runArrayMergeSync(
					target as Target[],
					command as Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
				)
	}
	if (command.kind === 'deleteFrom') {
		return target instanceof Set
			? runSetDeleteFromSync(
					target,
					command as Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
				)
			: runArrayDeleteFromSync(
					target as Target[],
					command as Extract<WriteCommand<Target, Source>, { readonly kind: 'deleteFrom' }>
				)
	}
	return runDirect(target, command) as readonly Target[]
}

/**
 * Writable memory root: query behavior delegated, writes mutate the live
 * backing collection via the owning `MemStore`.
 *
 * @example
 * ```ts
 * const target = provider.from(rows)
 * await provider.execute(target, { kind: 'insert', rows: [{ id: 1 }] })
 * ```
 */
export class MemTable<Entry extends object> extends ATable<Entry, MemHandle> {
	constructor(
		private readonly collection: MemHandle<Entry>,
		readonly owner: MemStore
	) {
		super()
	}
	get handle(): MemHandle<Entry> {
		return this.collection
	}
	get rows(): MemHandle<Entry> {
		return this.collection
	}
	get store(): MemStore {
		return this.owner
	}
	protected queryable(): Queryable<Entry> {
		return MemQueryable.from(this.collection as unknown as IterableRoot<Entry>, this.owner)
	}
	/** Compat: sync pipeline of the backing collection (tests reach sync helpers through it). */
	get syncQueryable(): SyncQueryable<Entry> {
		return this.sync()
	}
	private sync(): SyncQueryable<Entry> {
		return new DirectQueryable(this.collection as unknown as Iterable<Entry>, [], this.owner)
	}
	append(e: Entry): Queryable<Entry> {
		return this.sync().append(e) as unknown as Queryable<Entry>
	}
	prepend(e: Entry): Queryable<Entry> {
		return this.sync().prepend(e) as unknown as Queryable<Entry>
	}
	skipWhile(p: Predicate<Entry>): Queryable<Entry> {
		return this.sync().skipWhile(p) as unknown as Queryable<Entry>
	}
	takeWhile(p: Predicate<Entry>): Queryable<Entry> {
		return this.sync().takeWhile(p) as unknown as Queryable<Entry>
	}
	skipLast(n: number): Queryable<Entry> {
		return this.sync().skipLast(n) as unknown as Queryable<Entry>
	}
	takeLast(n: number): Queryable<Entry> {
		return this.sync().takeLast(n) as unknown as Queryable<Entry>
	}
	chunk(size: number): Queryable<Entry[]> {
		return this.sync().chunk(size) as unknown as Queryable<Entry[]>
	}
	zip<O, R>(o: SyncQueryable<O> | IterableRoot<O>, f: (a: Entry, b: O) => R): Queryable<R> {
		return this.sync().zip(o, f) as unknown as Queryable<R>
	}
	selectMany<O>(f: (e: Entry) => SyncQueryable<O> | O[] | Iterable<O>): Queryable<O> {
		return this.sync().selectMany(f) as unknown as Queryable<O>
	}
}
/**
 * In-memory write executor. `owner` is itself; `from(rows)` wraps a live
 * array/`Set` in a `MemTable` without copying.
 *
 * @example
 * ```ts
 * const store = MemStore.instance
 * const target = mem.from(rows)
 * await mem.execute(target, { kind: 'update', match: { id: 1 }, patch: { age: 26 } })
 * ```
 */
export class MemStore extends AStore<MemHandle> {
	private constructor() {
		super()
	}
	private static shared: MemStore | undefined
	/** Plain shared in-memory store: every root is a table, no composition step. */
	static get instance(): MemStore {
		MemStore.shared ??= new MemStore()
		setDefaultMemOwner(MemStore.shared)
		return MemStore.shared
	}
	from<Entry>(source: MemHandle<Entry>): MemTable<Entry & object>
	from<Entry>(source: never): MemTable<Entry & object> | Queryable<Entry>
	// implementation signature covers all overloads:
	from(source: MemHandle<unknown> | Iterable<unknown>): MemTable<object>
	from<Entry extends object>(
		source: MemHandle<Entry> | IterableRoot<Entry>
	): MemTable<Entry> | Queryable<Entry> {
		if (isObjectCollection(source)) {
			return new MemTable(source as MemHandle<object>, this) as unknown as Queryable<Entry>
		}
		if (scalarCollectionKind(source) !== null) {
			// Scalar table: same MemTable runner (insert tolerates scalars;
			// match/patch stay object-shaped, enforced at execution). One
			// localized cast — MemTable runners clone via structuredClone,
			// which handles primitives.
			return new MemTable(source as unknown as MemHandle<object>, this) as unknown as MemTable<
				Entry & object
			>
		}
		return MemQueryable.from(source as IterableRoot<Entry>, this.owner)
	}
	range(start: number, count: number): Queryable<number> {
		return range(start, count, this.owner)
	}
	repeat<Entry>(value: Entry, count: number): Queryable<Entry> {
		return repeat(value, count, this.owner)
	}
	empty<Entry>(): Queryable<Entry> {
		return empty<Entry>(this.owner)
	}
	get owner(): AExecutor<MemHandle> {
		return this
	}
	beginTransaction(): Promise<MemTransaction> {
		return Promise.resolve(new MemTransaction(this))
	}
	/**
	 * Start a transaction scoped to the declared writable targets.
	 *
	 * Validates every target before opening staged state: non-object targets
	 * and roots owned by another executor reject with no mutation.
	 */
	beginScopedTransaction(
		targets: readonly WriteTarget<object, MemHandle>[]
	): Promise<MemTransaction> {
		for (const target of targets) {
			if (target == null || typeof target !== 'object' || !('handle' in target)) {
				throw new Error('Transaction target must be a writable root with a handle.')
			}
			if ((target as WriteTarget<object, MemHandle>).owner !== this.owner) {
				throw new Error('Write target belongs to another CUD executor.')
			}
		}
		return Promise.resolve(new MemTransaction(this, this.owner))
	}
	protected async doExecute<Target extends object, Source>(
		t: WriteTarget<Target, MemHandle>,
		c: WriteCommand<Target, Source>,
		r: 'count'
	): Promise<number>
	protected async doExecute<Target extends object, Source>(
		t: WriteTarget<Target, MemHandle>,
		c: WriteCommand<Target, Source>,
		r: 'rows'
	): Promise<readonly Target[]>
	protected async doExecute<Target extends object, Source>(
		target: WriteTarget<Target, MemHandle>,
		command: WriteCommand<Target, Source>,
		result: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		const rows = await runDirect(
			(target as ATable<Target, MemHandle>).handle as Target[] | Set<Target>,
			command
		)
		return result === 'count' ? rows.length : rows
	}
}

/**
 * Synchronous writable memory root: `SyncQueryable` reads over the live
 * backing collection plus sync CUD verbs delegating through the owning
 * `SyncMemStore` (`Async=false` instantiation — same runners, guards, and
 * clone discipline as async). No promises involved.
 */
export class SyncMemTable<Entry extends object>
	extends AQueryTable<Entry, MemHandle<Entry>, false>
	implements SyncQueryable<Entry>
{
	constructor(
		private readonly collection: MemHandle<Entry>,
		readonly owner: SyncMemStore
	) {
		super()
	}
	get handle(): MemHandle<Entry> {
		return this.collection
	}
	get rows(): MemHandle<Entry> {
		return this.collection
	}
	get store(): SyncMemStore {
		return this.owner
	}
	protected override queryable(): SyncQueryable<Entry> {
		return new DirectQueryable(this.collection as unknown as Iterable<Entry>, [], this.owner)
	}
	reverse(): SyncQueryable<Entry> {
		return this.queryable().reverse()
	}
	append(e: Entry): SyncQueryable<Entry> {
		return this.queryable().append(e)
	}
	prepend(e: Entry): SyncQueryable<Entry> {
		return this.queryable().prepend(e)
	}
	skipWhile(p: Predicate<Entry>): SyncQueryable<Entry> {
		return this.queryable().skipWhile(p)
	}
	takeWhile(p: Predicate<Entry>): SyncQueryable<Entry> {
		return this.queryable().takeWhile(p)
	}
	skipLast(n: number): SyncQueryable<Entry> {
		return this.queryable().skipLast(n)
	}
	takeLast(n: number): SyncQueryable<Entry> {
		return this.queryable().takeLast(n)
	}
	chunk(size: number): SyncQueryable<Entry[]> {
		return this.queryable().chunk(size)
	}
	zip<O, R>(o: SyncQueryable<O> | IterableRoot<O>, f: (a: Entry, b: O) => R): SyncQueryable<R> {
		return this.queryable().zip(o, f)
	}
	selectMany<O>(f: (e: Entry) => SyncQueryable<O> | O[] | Iterable<O>): SyncQueryable<O> {
		return this.queryable().selectMany(f)
	}
	*[Symbol.iterator](): Generator<Entry, void, void> {
		yield* this.queryable().toArray()
	}
}

/** Scalar-table roots (mem/sync shared): `Set<number>` et al get a table whose
 * `insert` tolerates scalars. Read/write the live collection via
 * `SyncMemStore` (sync) or `MemStore` (async) — same runners, guards, and
 * clone discipline, only the materialization edge differs. */
export function fromScalar<Entry>(source: MemHandle<Entry>): SyncMemTable<Entry & object>
export function fromScalar<Entry>(source: never): SyncMemTable<Entry & object>
export function fromScalar<Entry>(source: MemHandle<Entry>): SyncMemTable<Entry & object> {
	return SyncMemStore.instance.from(source as MemHandle<object>) as unknown as SyncMemTable<
		Entry & object
	>
}

/**
 * Synchronous in-memory executor sharing the async runners. `Async=false`
 * instantiation of the generic CUD path: `doExecute` runs `runDirectSync`
 * (same matching, defined-patch, clone, plan, and guard logic as async —
 * only the merge/deleteFrom materialization edge is sync) and returns
 * plain `number` / `readonly Entry[]` instead of promises.
 */
export class SyncMemStore extends AExecutor<MemHandle, false> {
	private static shared: SyncMemStore | undefined
	private constructor() {
		super()
	}
	/** Shared sync in-memory store: sync tables only, no promises. */
	static get instance(): SyncMemStore {
		SyncMemStore.shared ??= new SyncMemStore()
		return SyncMemStore.shared
	}
	get owner(): AExecutor<MemHandle, false> {
		return this
	}
	from<Entry>(source: MemHandle<Entry>): SyncMemTable<Entry & object>
	from<Entry>(source: never): SyncMemTable<Entry & object> | SyncQueryable<Entry>
	// implementation signature covers all overloads:
	from(source: MemHandle<unknown> | Iterable<unknown>): SyncMemTable<object>
	from<Entry extends object>(
		source: MemHandle<Entry> | IterableRoot<Entry>
	): SyncMemTable<Entry> | SyncQueryable<Entry> | SyncMemTable<Entry & object> {
		if (isObjectCollection(source)) {
			return new SyncMemTable(source as MemHandle<object>, this) as unknown as SyncMemTable<Entry>
		}
		if (scalarCollectionKind(source) !== null) {
			return new SyncMemTable(
				source as unknown as MemHandle<object>,
				this
			) as unknown as SyncMemTable<Entry>
		}
		assertReadableQueryable(source, 'from')
		assertIterableRoot(source as Iterable<Entry>, 'from')
		return new DirectQueryable(source as Iterable<Entry>, [], this.owner)
	}
	protected doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, MemHandle, false>,
		command: WriteCommand<Target, Source>,
		result: 'count'
	): number
	protected doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, MemHandle, false>,
		command: WriteCommand<Target, Source>,
		result: 'rows'
	): readonly Target[]
	protected doExecute<Target extends object, Source = any>(
		target: WriteTarget<Target, MemHandle, false>,
		command: WriteCommand<Target, Source>,
		result: 'count' | 'rows'
	): number | readonly Target[] {
		const collection = (target as SyncMemTable<Target>).handle as Target[] | Set<Target>
		const rows = runDirectSync(collection, command)
		return result === 'count' ? rows.length : rows
	}
}

/**
 * Staged in-memory transaction sharing the parent owner; commit swaps copies in place.
 *
 * `query(target)` reads the staged view; `execute()` stages writes without touching
 * the live collection until `commit()`. `rollback()` discards the staged copies.
 *
 * @example
 * ```ts
 * const tx = await provider.beginTransaction()
 * await tx.execute(target, { kind: 'delete', match: { id: 1 } })
 * await tx.commit() // or await tx.rollback()
 * ```
 */
export class MemTransaction extends AExecutor<MemHandle> implements Transaction<MemHandle> {
	private readonly staged = new Map<MemHandle, MemHandle>()
	private settled = false
	/**
	 * @param parent - raw provider holding staged state
	 * @param ownerOverride - executor identity for validation/reads when
	 * created via `beginScopedTransaction(targets)`
	 */
	constructor(
		private readonly parent: MemStore,
		private readonly ownerOverride?: AExecutor<MemHandle>
	) {
		super()
	}
	get owner(): AExecutor<MemHandle> {
		return this.ownerOverride ?? this.parent.owner
	}
	/** Whether commit/rollback already ran (drives scoped-query guards). */
	get isSettled(): boolean {
		return this.settled
	}
	/**
	 * Query the transaction's staged view of a writable root.
	 *
	 * Reads the staged copy (guarding every terminal/iterator against
	 * post-settlement execution). Aliases of the same live handle share one
	 * staged copy, so writes through one name are visible through the other.
	 * Independent concurrent transactions keep their own staged state — no
	 * stronger isolation or conflict detection beyond per-transaction staging.
	 *
	 * @param target - writable root declared for this transaction
	 * @returns guarded `Queryable` over the staged copy (live rows untouched until `commit()`)
	 * @throws when the transaction is settled, or the target belongs to another executor
	 */
	query<Entry extends object>(target: WriteTarget<Entry, MemHandle>): Queryable<Entry> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		if ((target as WriteTarget<Entry, MemHandle>).owner !== this.owner)
			throw new Error('Write target belongs to another CUD executor.')
		const stagedView = MemQueryable.from(this.stagingFor(target) as IterableRoot<Entry>, this.owner)
		return guardScopedQuery(stagedView, () => this.settled)
	}
	private stagingFor<Entry extends object>(
		target: WriteTarget<Entry, MemHandle>
	): Entry[] | Set<Entry> {
		const live = target.handle as unknown
		let copy = this.staged.get(live as MemHandle) as Entry[] | Set<Entry> | undefined
		if (!copy) {
			type AnyRow = Record<string, unknown> | number | string | boolean | bigint
			const cloneAny = cloneRow as (row: AnyRow) => AnyRow
			const liveUnknown = live as unknown
			copy = Array.isArray(liveUnknown)
				? (Array.from(liveUnknown as AnyRow[], cloneAny) as Entry[])
				: (new Set(Array.from(liveUnknown as Set<AnyRow>, cloneAny)) as Set<Entry>)
			this.staged.set(live as MemHandle, copy as MemHandle)
		}
		return copy
	}
	protected doExecute<Target extends object, Source>(
		t: WriteTarget<Target, MemHandle>,
		c: WriteCommand<Target, Source>,
		r: 'count'
	): Promise<number>
	protected doExecute<Target extends object, Source>(
		t: WriteTarget<Target, MemHandle>,
		c: WriteCommand<Target, Source>,
		r: 'rows'
	): Promise<readonly Target[]>
	protected async doExecute<Target extends object, Source>(
		t: WriteTarget<Target, MemHandle>,
		c: WriteCommand<Target, Source>,
		r: 'count' | 'rows'
	): Promise<number | readonly Target[]> {
		if (this.settled)
			return Promise.reject(new Error('Transaction has already been committed or rolled back.'))
		const rows = await runDirect(this.stagingFor(t), c)
		return r === 'count' ? rows.length : rows
	}
	async commit(): Promise<void> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		for (const [live, copy] of this.staged) {
			if (Array.isArray(live)) {
				live.length = 0
				live.push(...copy)
			} else {
				live.clear()
				for (const row of copy) live.add(row)
			}
		}
		this.staged.clear()
		this.settled = true
	}
	async rollback(): Promise<void> {
		if (this.settled) throw new Error('Transaction has already been committed or rolled back.')
		this.staged.clear()
		this.settled = true
	}
}

/** Memory singleton: `mem` is the store; `from` is sugar over it (see `./` entry). */
export const mem: MemStore = MemStore.instance
