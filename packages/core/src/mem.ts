import type { Transaction, WriteCommand, WriteCommandSource, WriteTarget } from './cud'
import { AExecutor, guardScopedQuery } from './cud'
import {
	applyArrayDeleteFrom,
	applyArrayMerge,
	applySetDeleteFrom,
	applySetMerge,
	runArrayDirectSync,
	runSetDirectSync,
} from './mem-cud'
import { DirectQueryable, empty, MemQueryable, range, repeat, setDefaultMemOwner } from './mem-linq'
import type { MemHandle } from './mem-sync'
import { cloneRow, isObjectCollection, scalarCollectionKind } from './mem-sync'
import type { IterableRoot, MemTableExtras, Queryable, SyncQueryable } from './query'
import { syncExtrasMethods } from './query'
import { AStore } from './store'
import { ATable } from './table'
import { idFct } from './utils'
import { assertReadableQueryable } from './write-only-common'

export type { SyncMemTable } from './mem-cud'
export type { MemHandle } from './mem-sync'
// Back-compat: `mem.ts` stays the full async+sync entry, so sync helpers
// historically imported from here keep resolving. The dedicated write edge
// is `./mem-cud`; new code (and the `@linq.ts/core/sync` entry) imports the
// table + store from `./mem-sync` directly.
export { SyncMemStore, scalarCollectionKind } from './mem-sync'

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
 * Merge a materialized source into an array target. The source is read once
 * before any mutation; matches and actions are fully computed before the
 * array changes, so any failure leaves the array untouched.
 */
async function runArrayMerge<Target extends object, Source>(
	rows: Target[],
	command: Extract<WriteCommand<Target, Source>, { readonly kind: 'mergeFrom' }>
): Promise<readonly Target[]> {
	const sourceRows = await materializeMergeSource(command.source)
	return applyArrayMerge(rows as object[], sourceRows, command as never) as readonly Target[]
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
	return applyArrayDeleteFrom(rows as object[], sourceRows, command as never) as readonly Target[]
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
	return applySetMerge(rows as Set<object>, sourceRows, command as never) as readonly Target[]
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
	return applySetDeleteFrom(rows as Set<object>, sourceRows, command as never) as readonly Target[]
}

/**
 * In-place command runner over `rows` — async merge/deleteFrom edges via the
 * async materializer; all other commands already run synchronously.
 */
function runArrayDirect<Target extends object, Source>(
	rows: Target[],
	command: WriteCommand<Target, Source>
): Promise<readonly Target[]> | readonly Target[] {
	if (command.kind === 'mergeFrom') return runArrayMerge(rows, command)
	if (command.kind === 'deleteFrom') return runArrayDeleteFrom(rows, command)
	return runArrayDirectSync(rows as object[], command as never) as readonly Target[]
}

/** Set-native command runner — async merge/deleteFrom edges via the async materializer. */
function runSetDirect<Target extends object, Source>(
	rows: Set<Target>,
	command: WriteCommand<Target, Source>
): Promise<readonly Target[]> | readonly Target[] {
	if (command.kind === 'mergeFrom') return runSetMerge(rows, command)
	if (command.kind === 'deleteFrom') return runSetDeleteFrom(rows, command)
	return runSetDirectSync(rows as Set<object>, command as never) as readonly Target[]
}

/** Dispatch to the array or Set runner based on the backing collection. */
function runDirect<Target extends object, Source>(
	target: MemHandle<Target>,
	command: WriteCommand<Target, Source>
): Promise<readonly Target[]> | readonly Target[] {
	if (target instanceof Set)
		return runSetDirect(target as Set<object>, command as never) as
			| Promise<readonly Target[]>
			| readonly Target[]
	return runArrayDirect(target as object[], command as never) as
		| Promise<readonly Target[]>
		| readonly Target[]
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
const memTableExtraMethods = syncExtrasMethods.filter(
	(m): m is Exclude<(typeof syncExtrasMethods)[number], 'reverse'> => m !== 'reverse'
)

class MemTableBase<Entry> extends ATable<Entry, MemHandle> {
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
	/** Public sync pipeline view for `idFct` forwarding (same object as `sync()`). */
	get delegate(): SyncQueryable<Entry> {
		return this.sync()
	}
	private sync(): SyncQueryable<Entry> {
		return new DirectQueryable(this.collection as unknown as Iterable<Entry>, [], this.owner)
	}
}

const MemTableMixed = idFct<typeof MemTableBase, SyncQueryable<unknown>>(
	MemTableBase as unknown as typeof MemTableBase,
	memTableExtraMethods,
	(self) => self.delegate as unknown as SyncQueryable<unknown>,
	(result) => result as unknown
)

/**
 * Writable memory root: query behavior delegated, writes mutate the live
 * backing collection via the owning `MemStore`.
 *
 * Own members stay hand-written (accessors, `queryable`, `syncQueryable`);
 * the similar sync-only extras forward via `idFct` with `Queryable`
 * signatures (`MemTableExtras`).
 *
 * @example
 * ```ts
 * const target = provider.from(rows)
 * await provider.execute(target, { kind: 'insert', rows: [{ id: 1 }] })
 * ```
 */
export interface MemTable<Entry> extends ATable<Entry, MemHandle>, MemTableExtras<Entry> {
	readonly handle: MemHandle<Entry>
	readonly rows: MemHandle<Entry>
	readonly store: MemStore
	readonly syncQueryable: SyncQueryable<Entry>
	/** Public sync pipeline view for `idFct` forwarding (same object as `sync()`). */
	readonly delegate: SyncQueryable<Entry>
}
export const MemTable: new <Entry>(
	collection: MemHandle<Entry>,
	owner: MemStore
) => ATable<Entry, MemHandle> & MemTable<Entry> = MemTableMixed as unknown as new <Entry>(
	collection: MemHandle<Entry>,
	owner: MemStore
) => ATable<Entry, MemHandle> & MemTable<Entry>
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
	from<Entry>(source: MemHandle<Entry>): MemTable<Entry>
	from<Entry>(source: never): MemTable<Entry> | Queryable<Entry>
	// implementation signature covers all overloads:
	from(source: MemHandle<unknown> | Iterable<unknown>): MemTable<object>
	from<Entry>(source: MemHandle<Entry> | IterableRoot<Entry>): MemTable<Entry> | Queryable<Entry> {
		if (isObjectCollection(source)) {
			return new MemTable(source as MemHandle<Entry>, this) as unknown as MemTable<Entry>
		}
		if (scalarCollectionKind(source) !== null) {
			// Scalar table: same MemTable runner (insert tolerates scalars;
			// match/patch stay object-shaped, enforced at execution). One
			// localized cast — MemTable runners clone via structuredClone,
			// which handles primitives.
			return new MemTable(source as unknown as MemHandle<Entry>, this) as unknown as MemTable<Entry>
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
		targets: readonly WriteTarget<unknown, MemHandle>[]
	): Promise<MemTransaction> {
		for (const target of targets) {
			if (target == null || typeof target !== 'object' || !('handle' in target)) {
				throw new Error('Transaction target must be a writable root with a handle.')
			}
			if ((target as WriteTarget<unknown, MemHandle>).owner !== this.owner) {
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
		const rows = (await runDirect(
			(target as ATable<Target, MemHandle>).handle as unknown as MemHandle<object>,
			command as WriteCommand<object, Source>
		)) as readonly Target[]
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
	private stagingFor<Entry>(target: WriteTarget<Entry, MemHandle>): Entry[] | Set<Entry> {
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
		const rows = (await runDirect(
			this.stagingFor(t) as unknown as MemHandle<object>,
			c as WriteCommand<object, Source>
		)) as readonly Target[]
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
