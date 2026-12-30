/**
 * Sync-only read core with no CUD machinery: leaf helpers shared with the
 * async entry plus the readable `SyncMemStore` shell. `sync.ts` (the
 * `@linq.ts/core/sync` entry) points here so sync bundles never retain the
 * write machinery — planners, appliers, handler dicts, sync dispatch, the
 * `SyncMemTable`/verb wiring, or the write-only surface. Add the write edge
 * with one additive side-effect import of a write feature plugin (narrow
 * `mem-insert`/`mem-update`/`mem-delete`/`mem-merge` or the full `mem`
 * umbrella), which installs handlers onto the thin shell below. The async
 * entry (`mem.ts`) reuses these shared helpers — one copy, no duplication.
 */
import type { Match, WriteCommand, WriteCommandSource, WriteTarget } from './cud'
import { AExecutor } from './cud'
import { memWriteSync, missingWriteFeatureError } from './mem-features'
import { DirectQueryable } from './mem-linq'
import type { SyncQueryable } from './query'
import { assertIterableRoot, stableKey } from './query'
import { syncReadOwner } from './sync-read-owner'
import { TABLE_SOURCE } from './table-brand'
import { VIEW_SOURCE, viewSourceOf } from './view-source'
import { assertReadableQueryable } from './write-only-common'

/** Clone a row so stored, staged, and returned snapshots never alias each other. */
export function cloneRow<Entry>(row: Entry): Entry {
	const sc = (globalThis as { structuredClone?: <T>(value: T) => T }).structuredClone
	if (typeof sc === 'function') return sc(row)
	return JSON.parse(JSON.stringify(row)) as Entry
}

/** Partial-object match: `undefined` ignored, `null` matches only null, else stableKey equality. */
export function matchesPartial<Entry>(row: Entry, example: Partial<Entry>): boolean {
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

export function toArrayPredicate<Entry>(match: Match<Entry>): (row: Entry) => boolean {
	if (typeof match === 'function') return (row: Entry) => match(cloneRow(row))
	return (row: Entry) => matchesPartial(row, match)
}

/** Drop `undefined` patch fields so they never overwrite existing values. */
export function definedPatch<Entry>(patch: Partial<Entry>): Partial<Entry> {
	const out: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(patch)) {
		if (value !== undefined) out[key] = value
	}
	return out as Partial<Entry>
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
export function isObjectCollection(source: unknown): source is MemHandle<object> {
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
export function scalarRowKind(row: unknown): 'number' | 'string' | 'boolean' | 'bigint' | null {
	const t = typeof row
	return t === 'number' || t === 'string' || t === 'boolean' || t === 'bigint' ? t : null
}

/**
 * Thin sync table shell: `from` over Array/Set yields this (table-always
 * surface); any other non-string iterable yields a read-only
 * `DirectQueryable` view. Carries the CUD verb surface itself — reads work,
 * writes dispatch through the owning store's `doExecute`, which throws the
 * missing-plugin error until the matching write feature (`mem-insert`,
 * `mem-update`, `mem-delete`, `mem-merge`) or the full `mem` umbrella is
 * installed. Keeps the read-only sync bundle free of `table.ts`/`cud.ts`
 * verb machinery (verbs are hand-written one-liners here, not inherited).
 */
export interface SyncMemTableShell<Entry> extends SyncQueryable<Entry> {
	/** Capability brand — write dispatch and LQ guards probe this, not `instanceof`. */
	readonly [TABLE_SOURCE]: true
	readonly handle: MemHandle<Entry>
	readonly rows: MemHandle<Entry>
	readonly store: SyncMemStoreShell
	readonly owner: SyncMemStoreShell
	readonly delegate: SyncQueryable<Entry>
	[Symbol.iterator](): Generator<Entry, void, void>
	insert(rows: readonly Entry[]): number
	insertGet(rows: readonly Entry[]): readonly Entry[]
	update(
		match: Match<Entry>,
		patch: Partial<Entry> | ((row: Entry) => Partial<Entry>),
		options?: { allowFullTable?: boolean; expected?: 'one'; extra?: Record<string, unknown> }
	): number
	updateGet(
		match: Match<Entry>,
		patch: Partial<Entry> | ((row: Entry) => Partial<Entry>),
		options?: { allowFullTable?: boolean; expected?: 'one'; extra?: Record<string, unknown> }
	): readonly Entry[]
	delete(
		match: Match<Entry>,
		options?: { allowFullTable?: boolean; expected?: 'one'; extra?: Record<string, unknown> }
	): number
	deleteGet(
		match: Match<Entry>,
		options?: { allowFullTable?: boolean; expected?: 'one'; extra?: Record<string, unknown> }
	): readonly Entry[]
	deleteFrom<Source>(
		source: WriteCommandSource<Source>,
		match: (target: Entry, source: Source) => boolean,
		options?: { allowFullTable?: boolean; expected?: 'one'; extra?: Record<string, unknown> }
	): number
	deleteFromGet<Source>(
		source: WriteCommandSource<Source>,
		match: (target: Entry, source: Source) => boolean,
		options?: { allowFullTable?: boolean; expected?: 'one'; extra?: Record<string, unknown> }
	): readonly Entry[]
	upsert(
		match: Match<Entry>,
		insert: Entry,
		patch: Partial<Entry> | ((row: Entry) => Partial<Entry>)
	): number
	upsertGet(
		match: Match<Entry>,
		insert: Entry,
		patch: Partial<Entry> | ((row: Entry) => Partial<Entry>)
	): readonly Entry[]
	mergeFrom<Source>(
		source: WriteCommandSource<Source>,
		match: (target: Entry, source: Source) => boolean,
		actions: {
			whenMatched?: (target: Entry, source: Source) => Partial<Entry>
			whenNotMatched: (source: Source) => Entry
		}
	): number
	mergeFromGet<Source>(
		source: WriteCommandSource<Source>,
		match: (target: Entry, source: Source) => boolean,
		actions: {
			whenMatched?: (target: Entry, source: Source) => Partial<Entry>
			whenNotMatched: (source: Source) => Entry
		}
	): readonly Entry[]
	supportsReturning(): boolean
	executeCommand<Source>(command: WriteCommand<Entry, Source>): number
	executeCommandReturning<Source>(command: WriteCommand<Entry, Source>): readonly Entry[]
}

/**
 * Writable sync table name. The thin shell returned by
 * `SyncMemStoreShell.from` already carries the full CUD verb surface
 * (dispatching through installed write handlers, missing-plugin error
 * otherwise), so this is a plain alias: no separate class, no `table.ts`
 * inheritance in the read-only bundle.
 */
export type SyncMemTable<Entry> = SyncMemTableShell<Entry>

/**
 * Shared sync root: `from` over Array/Set yields a thin `SyncMemTableShell`
 * (table-always surface, missing-plugin `doExecute`); other iterables yield a
 * read-only `DirectQueryable` view.
 */
export class SyncMemStoreShell extends AExecutor<MemHandle, false> {
	private static shared: SyncMemStoreShell | undefined
	private constructor() {
		super()
		syncReadOwner.current = this
	}
	/** Shared sync in-memory root factory: table shells for Array/Set, views otherwise. */
	static get instance(): SyncMemStoreShell {
		SyncMemStoreShell.shared ??= new SyncMemStoreShell()
		return SyncMemStoreShell.shared
	}
	get owner(): AExecutor<MemHandle, false> {
		return this as unknown as AExecutor<MemHandle, false>
	}
	from<Entry>(source: MemHandle<Entry>): SyncMemTableShell<Entry>
	from<Entry>(source: never): SyncMemTableShell<Entry>
	from(source: MemHandle<unknown> | Iterable<unknown>): SyncMemTableShell<object>
	from<Entry>(source: Iterable<Entry>): SyncQueryable<Entry> | SyncMemTableShell<object>
	from<Entry>(
		source: Iterable<Entry> | MemHandle<unknown>
	): SyncQueryable<Entry> | SyncMemTableShell<object> {
		if (Array.isArray(source) || source instanceof Set) {
			const self = this
			const collection = source as MemHandle<object>
			const view = SyncMemStore.readableFrom(collection as unknown as Iterable<object>)
			// Table-always surface: reads delegate to the live view, writes
			// dispatch through the store (missing-plugin hint until a write
			// plugin installs its handlers; installed runners execute).
			// Hand-written one-liners — no `table.ts` inheritance in the
			// read-only bundle.
			const verbs = {
				supportsReturning() {
					return self.supportsWriteReturning()
				},
				executeCommand<Source>(command: WriteCommand<object, Source>): number {
					return self.execute(
						shell as unknown as WriteTarget<object, MemHandle, false>,
						command as WriteCommand<object, Source>
					)
				},
				executeCommandReturning<Source>(command: WriteCommand<object, Source>): readonly object[] {
					return self.executeReturning(
						shell as unknown as WriteTarget<object, MemHandle, false>,
						command as WriteCommand<object, Source>
					)
				},
				insert(rows: readonly object[]): number {
					return verbs.executeCommand({ kind: 'insert', rows })
				},
				insertGet(rows: readonly object[]): readonly object[] {
					return verbs.executeCommandReturning({ kind: 'insert', rows })
				},
				update(
					match: Match<object>,
					patch: Partial<object> | ((row: object) => Partial<object>),
					options?: { allowFullTable?: boolean; expected?: 'one'; extra?: Record<string, unknown> }
				): number {
					return verbs.executeCommand({ ...options, kind: 'update', match, patch })
				},
				updateGet(
					match: Match<object>,
					patch: Partial<object> | ((row: object) => Partial<object>),
					options?: { allowFullTable?: boolean; expected?: 'one'; extra?: Record<string, unknown> }
				): readonly object[] {
					return verbs.executeCommandReturning({ ...options, kind: 'update', match, patch })
				},
				delete(
					match: Match<object>,
					options?: { allowFullTable?: boolean; expected?: 'one'; extra?: Record<string, unknown> }
				): number {
					return verbs.executeCommand({ ...options, kind: 'delete', match })
				},
				deleteGet(
					match: Match<object>,
					options?: { allowFullTable?: boolean; expected?: 'one'; extra?: Record<string, unknown> }
				): readonly object[] {
					return verbs.executeCommandReturning({ ...options, kind: 'delete', match })
				},
				deleteFrom<Source>(
					source: WriteCommandSource<Source>,
					match: (target: object, source: Source) => boolean,
					options?: { allowFullTable?: boolean; expected?: 'one'; extra?: Record<string, unknown> }
				): number {
					return verbs.executeCommand({ ...options, kind: 'deleteFrom', source, match })
				},
				deleteFromGet<Source>(
					source: WriteCommandSource<Source>,
					match: (target: object, source: Source) => boolean,
					options?: { allowFullTable?: boolean; expected?: 'one'; extra?: Record<string, unknown> }
				): readonly object[] {
					return verbs.executeCommandReturning({
						...options,
						kind: 'deleteFrom',
						source,
						match,
					})
				},
				upsert(
					match: Match<object>,
					insert: object,
					patch: Partial<object> | ((row: object) => Partial<object>)
				): number {
					return verbs.executeCommand({ kind: 'upsert', match, insert, patch })
				},
				upsertGet(
					match: Match<object>,
					insert: object,
					patch: Partial<object> | ((row: object) => Partial<object>)
				): readonly object[] {
					return verbs.executeCommandReturning({ kind: 'upsert', match, insert, patch })
				},
				mergeFrom<Source>(
					source: WriteCommandSource<Source>,
					match: (target: object, source: Source) => boolean,
					actions: {
						whenMatched?: (target: object, source: Source) => Partial<object>
						whenNotMatched: (source: Source) => object
					}
				): number {
					return verbs.executeCommand({ kind: 'mergeFrom', source, match, ...actions })
				},
				mergeFromGet<Source>(
					source: WriteCommandSource<Source>,
					match: (target: object, source: Source) => boolean,
					actions: {
						whenMatched?: (target: object, source: Source) => Partial<object>
						whenNotMatched: (source: Source) => object
					}
				): readonly object[] {
					return verbs.executeCommandReturning({
						kind: 'mergeFrom',
						source,
						match,
						...actions,
					})
				},
			}
			const shell = Object.assign(Object.create(view), verbs, {
				[TABLE_SOURCE]: true as const,
				handle: collection,
				rows: collection,
				store: self,
				owner: self,
				delegate: view,
				bind(values: Record<string, number | string | boolean | null | undefined>) {
					return (view as SyncQueryable<object>).bind(values)
				},
			}) as object
			Object.defineProperty(shell, VIEW_SOURCE, {
				value: viewSourceOf(view),
				configurable: true,
			})
			return shell as unknown as SyncMemTableShell<object>
		}
		return SyncMemStore.readableFrom(source as Iterable<Entry>)
	}
	static readableFrom<Entry>(source: Iterable<Entry>): SyncQueryable<Entry> {
		assertReadableQueryable(source, 'from')
		assertIterableRoot(source as Iterable<Entry>, 'from')
		const owner = SyncMemStore.instance as unknown as AExecutor<MemHandle, false>
		return new DirectQueryable(source as Iterable<Entry>, [], owner)
	}
	protected doExecute<Target extends object, Source>(
		target: WriteTarget<Target, MemHandle, false>,
		command: WriteCommand<Target, Source>,
		result: 'count'
	): number
	protected doExecute<Target extends object, Source>(
		target: WriteTarget<Target, MemHandle, false>,
		command: WriteCommand<Target, Source>,
		result: 'rows'
	): readonly Target[]
	protected doExecute<Target extends object, Source>(
		target: WriteTarget<Target, MemHandle, false>,
		command: WriteCommand<Target, Source>,
		result: 'count' | 'rows'
	): number | readonly Target[] {
		const handler = memWriteSync(command.kind) as unknown as
			| ((target: MemHandle<Target>, command: WriteCommand<Target, Source>) => readonly Target[])
			| undefined
		if (handler === undefined) throw missingWriteFeatureError(`sync ${command.kind}`, command.kind)
		const collection = (target as unknown as { handle: MemHandle<Target> }).handle
		const rows = handler(collection, command)
		return result === 'count' ? rows.length : rows
	}
}

/**
 * Readable sync in-memory root shell (see `SyncMemStoreShell`): `from`
 * returns thin table shells for Array/Set, read-only views otherwise.
 * `doExecute` dispatches through installed write handlers and throws the
 * missing-plugin error when the matching feature is not installed.
 */
export type SyncMemStore = SyncMemStoreShell
// (no biome-ignore: `type X` + `const X` in different declarations is the
// documented type/value-pair pattern, not a redeclaration)
export const SyncMemStore = SyncMemStoreShell

/** Read-only shell `from`: any non-string iterable yields a live `DirectQueryable` view. */
export function syncFrom<Entry>(source: Iterable<Entry>): SyncQueryable<Entry> {
	return SyncMemStore.readableFrom(source)
}
