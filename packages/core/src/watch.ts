// Opt-in observation entry: exact listening and keyed snapshot differences over
// an ordinary query. Kept out of the default bundle; queryables only carry
// optional lightweight source metadata.
import {
	type Await,
	buildDictionary,
	buildHashSet,
	buildLookup,
	type Queryable,
	type SyncQueryable,
} from './query'
import {
	mergeViewDependencies,
	opaqueViewDependency,
	subscribeViewSource,
	VIEW_SOURCE,
	type ViewDependency,
	type ViewSignalSource,
	viewSourceOf,
} from './view-source'

export type { ViewSignalSource } from './view-source'

export type WatchKey = string | number

export interface WatchDependencyCoverage {
	readonly kind: string
	readonly table?: string
	readonly sources: readonly ViewSignalSource[]
	readonly complete: boolean
	readonly reason?: string
}

export interface WatchCoverage {
	readonly dependencies: readonly WatchDependencyCoverage[]
	readonly sources: readonly ViewSignalSource[]
	readonly complete: boolean
	readonly gaps: readonly string[]
}

export interface KeyedChanges<Entry> {
	readonly changed: boolean
	readonly added: Entry[]
	readonly removed: Entry[]
	readonly updated: { before: Entry; after: Entry }[]
}

export interface WatchOptions<Entry, Key extends WatchKey = WatchKey> {
	/** Unique string/number key per result row for keyed `changes()`. */
	key?: (entry: Entry) => Key
	/** Value equality override; required when snapshots contain unsupported values. */
	equals?: (a: Entry, b: Entry) => boolean
	/** Copy override; required together with `equals` when rows contain unsupported values. */
	snapshot?: (entry: Entry) => Entry
	/** Host/provider push hook: signal external changes after they become queryable. */
	/** Host/provider push hook: signal external changes after they become queryable. */
	subscribeInvalidations?: (signal: () => void) => unknown
}

export interface ObservedQueryBase<Entry, Async extends boolean> {
	readonly coverage: WatchCoverage
	readonly dirty: boolean
	isDirty(): boolean
	toArray(): Await<Async, Entry[]>
	toList(): Await<Async, Entry[]>
	toHashSet(): Await<Async, Set<Entry>>
	toDictionary<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Await<Async, Map<Key, Element>>
	toLookup<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): Await<Async, Map<Key, Element[]>>
	changed(): Await<Async, boolean>
	changes(): Await<Async, KeyedChanges<Entry>>
	subscribeDirty(callback: () => void): () => void
	subscribe(
		next: (rows: Entry[]) => void | Promise<void>,
		onError?: (error: unknown) => void
	): () => void
	invalidate(): void
	dispose(): void
}

export interface ObservedQuery<Entry> extends ObservedQueryBase<Entry, true> {}
export interface SyncObservedQuery<Entry> extends ObservedQueryBase<Entry, false> {}

interface Subscriber<Entry> {
	next: (rows: Entry[]) => void | Promise<void>
	onError?: (error: unknown) => void
	delivered: Entry[] | null
	active: boolean
}

type KeyMap<Entry> = Map<WatchKey, Entry>

function isPlainRecord(value: object): boolean {
	const proto = Object.getPrototypeOf(value)
	return proto === Object.prototype || proto === null
}

/** Default isolated snapshot: acyclic plain records/arrays/Dates/primitives only. */
function defaultSnapshot(value: unknown, seen: Set<object> = new Set()): unknown {
	if (value === null) return null
	const type = typeof value
	if (
		type === 'string' ||
		type === 'number' ||
		type === 'boolean' ||
		type === 'undefined' ||
		type === 'bigint'
	) {
		return value
	}
	if (type !== 'object') {
		throw new Error(
			'watch() cannot snapshot unsupported value (function/symbol); pass { snapshot, equals } options to observe rows containing it.'
		)
	}
	const obj = value as object
	if (obj instanceof Date) return new Date(obj.getTime())
	if (seen.has(obj)) {
		throw new Error(
			'watch() cannot snapshot cyclic values; pass { snapshot, equals } options to observe them.'
		)
	}
	if (Array.isArray(obj)) {
		seen.add(obj)
		try {
			return obj.map((item) => defaultSnapshot(item, seen))
		} finally {
			seen.delete(obj)
		}
	}
	if (isPlainRecord(obj)) {
		seen.add(obj)
		try {
			const out: Record<string, unknown> = {}
			for (const key of Object.keys(obj)) {
				out[key] = defaultSnapshot((obj as Record<string, unknown>)[key], seen)
			}
			return out
		} finally {
			seen.delete(obj)
		}
	}
	throw new Error(
		`watch() cannot snapshot unsupported value (${obj.constructor?.name ?? 'object'}); pass { snapshot, equals } options to observe rows containing it.`
	)
}

function defaultEquals(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true
	if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
	if (a instanceof Date || b instanceof Date) {
		return a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
	}
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
		for (let i = 0; i < a.length; i++) if (!defaultEquals(a[i], b[i])) return false
		return true
	}
	if (!isPlainRecord(a) || !isPlainRecord(b)) {
		throw new Error(
			'watch() cannot compare unsupported values; pass { snapshot, equals } options to observe rows containing them.'
		)
	}
	const ak = Object.keys(a)
	const bk = Object.keys(b)
	if (ak.length !== bk.length) return false
	for (const key of ak) {
		if (!Object.hasOwn(b, key)) return false
		if (!defaultEquals((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
			return false
	}
	return true
}

function cloneGeneric(value: unknown, seen: Map<object, unknown> = new Map()): unknown {
	if (value === null) return null
	const type = typeof value
	if (type !== 'object') return value
	const obj = value as object
	const existing = seen.get(obj)
	if (existing !== undefined) return existing
	if (obj instanceof Date) return new Date(obj.getTime())
	if (obj instanceof RegExp) return new RegExp(obj.source, obj.flags)
	if (obj instanceof ArrayBuffer) return obj.slice(0)
	if (ArrayBuffer.isView(obj)) {
		const typed = obj as unknown as {
			buffer: ArrayBuffer
			byteOffset: number
			byteLength: number
			constructor: new (buffer: ArrayBuffer) => unknown
		}
		const slice = typed.buffer.slice(typed.byteOffset, typed.byteOffset + typed.byteLength)
		const bufferGlobal = (
			globalThis as {
				Buffer?: { isBuffer(value: unknown): boolean; from(value: ArrayBuffer): unknown }
			}
		).Buffer
		if (bufferGlobal?.isBuffer(obj)) return bufferGlobal.from(slice)
		try {
			return new typed.constructor(slice)
		} catch {
			return new Uint8Array(slice)
		}
	}
	if (Array.isArray(obj)) {
		const out: unknown[] = []
		seen.set(obj, out)
		for (const item of obj) out.push(cloneGeneric(item, seen))
		return out
	}
	if (obj instanceof Map) {
		const out = new Map<unknown, unknown>()
		seen.set(obj, out)
		for (const [k, v] of obj) out.set(cloneGeneric(k, seen), cloneGeneric(v, seen))
		return out
	}
	if (obj instanceof Set) {
		const out = new Set<unknown>()
		seen.set(obj, out)
		for (const v of obj) out.add(cloneGeneric(v, seen))
		return out
	}
	const out = Object.create(Object.getPrototypeOf(obj)) as Record<PropertyKey, unknown>
	seen.set(obj, out)
	for (const key of Reflect.ownKeys(obj)) {
		const descriptor = Object.getOwnPropertyDescriptor(obj, key)
		if (!descriptor) continue
		if ('value' in descriptor) descriptor.value = cloneGeneric(descriptor.value, seen)
		try {
			Object.defineProperty(out, key, descriptor)
		} catch {
			/* non-configurable exotic own property */
		}
	}
	return out
}

function uniqueSources(lists: readonly (readonly ViewSignalSource[])[]): ViewSignalSource[] {
	const out: ViewSignalSource[] = []
	for (const list of lists) for (const s of list) if (!out.includes(s)) out.push(s)
	return out
}

class ObservedQueryImpl<Entry> {
	private readonly view: Queryable<Entry> | SyncQueryable<Entry>
	private readonly asyncFlavor: boolean
	private readonly keyFn?: (entry: Entry) => WatchKey
	private readonly equalsFn?: (a: Entry, b: Entry) => boolean
	private readonly snapshotFn?: (entry: Entry) => Entry
	private readonly dependencies: readonly ViewDependency[]
	private readonly coverageValue: WatchCoverage
	private readonly unsubscribers: (() => void)[] = []

	private generation = 0
	private hasAck = false
	private dirtyFlag = true
	private baseline: Entry[] | null = null
	private disposed = false

	private readonly dirtyListeners = new Set<() => void>()
	private dirtyScheduled = false

	private readonly subscribers = new Set<Subscriber<Entry>>()
	private exactRunning = false
	private exactPending = false

	constructor(view: Queryable<Entry> | SyncQueryable<Entry>, options: WatchOptions<Entry>) {
		this.view = view
		this.asyncFlavor = typeof (view as Queryable<Entry>)[Symbol.asyncIterator] === 'function'
		this.keyFn = options.key
		this.equalsFn = options.equals
		this.snapshotFn = options.snapshot

		const meta = viewSourceOf(view)
		if (meta?.oneShot) throw new Error(meta.oneShot)
		const deps = meta
			? [...meta.dependencies]
			: [opaqueViewDependency(view, 'queryable without source metadata')]
		const oneShot = deps.find((dep) => dep.oneShot)
		if (oneShot) throw new Error(oneShot.reason ?? 'one-shot iterator root')
		this.dependencies = mergeViewDependencies(deps)

		const hasHost = typeof options.subscribeInvalidations === 'function'
		const sourceLists = this.dependencies.map((dep) => dep.sources)
		if (hasHost) sourceLists.push(['host-signals'])
		const sources = uniqueSources([...sourceLists, ['manual']])
		const gaps = this.dependencies
			.filter((dep) => !dep.complete)
			.map((dep) => dep.reason ?? `${dep.kind} source is incomplete`)
		this.coverageValue = {
			dependencies: this.dependencies.map((dep) => ({
				kind: dep.kind,
				...(dep.table ? { table: dep.table } : {}),
				sources: hasHost ? uniqueSources([dep.sources, ['host-signals']]) : [...dep.sources],
				complete: dep.complete,
				...(dep.reason ? { reason: dep.reason } : {}),
			})),
			sources,
			complete: this.dependencies.every((dep) => dep.complete),
			gaps,
		}

		// Attach signals before any read.
		for (const dep of this.dependencies) {
			if (dep.sources.length === 0) continue
			if (typeof dep.id !== 'object') continue
			if (dep.id === opaqueDependencyId) continue
			this.unsubscribers.push(subscribeViewSource(dep.id, dep.table, () => this.handleSignal()))
		}
		if (hasHost) {
			try {
				const teardown = options.subscribeInvalidations!(() => this.handleSignal())
				if (typeof teardown === 'function') this.unsubscribers.push(teardown as () => void)
			} catch (err) {
				this.dispose()
				throw err
			}
		}
	}

	get coverage(): WatchCoverage {
		return this.coverageValue
	}
	get dirty(): boolean {
		return this.dirtyFlag
	}
	isDirty(): boolean {
		return this.dirtyFlag
	}

	private assertUsable(): void {
		if (this.disposed) throw new Error('ObservedQuery has been disposed.')
	}

	private handleSignal(): void {
		if (this.disposed) return
		this.generation++
		this.dirtyFlag = true
		this.scheduleDirtyCallbacks()
		if (this.subscribers.size > 0) this.scheduleExact()
	}

	invalidate(): void {
		this.assertUsable()
		this.handleSignal()
	}

	dispose(): void {
		if (this.disposed) return
		this.disposed = true
		for (const unsub of this.unsubscribers) {
			try {
				unsub()
			} catch {
				/* teardown is isolated */
			}
		}
		this.unsubscribers.length = 0
		this.dirtyListeners.clear()
		for (const sub of this.subscribers) sub.active = false
		this.subscribers.clear()
	}

	private scheduleDirtyCallbacks(): void {
		if (this.dirtyListeners.size === 0 || this.dirtyScheduled) return
		this.dirtyScheduled = true
		queueMicrotask(() => {
			this.dirtyScheduled = false
			if (this.disposed) return
			for (const callback of [...this.dirtyListeners]) {
				if (!this.dirtyListeners.has(callback)) continue
				try {
					callback()
				} catch {
					/* callback errors are isolated */
				}
			}
		})
	}

	subscribeDirty(callback: () => void): () => void {
		this.assertUsable()
		this.dirtyListeners.add(callback)
		return () => {
			this.dirtyListeners.delete(callback)
		}
	}

	subscribe(
		next: (rows: Entry[]) => void | Promise<void>,
		onError?: (error: unknown) => void
	): () => void {
		this.assertUsable()
		const sub: Subscriber<Entry> = { next, onError, delivered: null, active: true }
		this.subscribers.add(sub)
		this.scheduleExact()
		return () => {
			sub.active = false
			this.subscribers.delete(sub)
		}
	}

	private scheduleExact(): void {
		if (this.disposed || this.subscribers.size === 0) return
		if (this.exactRunning) {
			this.exactPending = true
			return
		}
		this.exactRunning = true
		void this.runExactLoop()
			.catch((error) => {
				this.dirtyFlag = true
				this.reportExactError(error)
			})
			.finally(() => {
				this.exactRunning = false
				if (!this.disposed && this.exactPending && this.subscribers.size > 0) {
					this.exactPending = false
					this.scheduleExact()
				}
			})
	}

	private async runExactLoop(): Promise<void> {
		await Promise.resolve()
		do {
			this.exactPending = false
			if (this.disposed || this.subscribers.size === 0) return
			const startGen = this.generation
			let fresh: Entry[]
			try {
				if (this.asyncFlavor) fresh = await this.readSnapshotAsync()
				else {
					fresh = this.snapshotRows(this.readRawSync())
					this.validateKeys(fresh)
				}
			} catch (error) {
				this.dirtyFlag = true
				this.reportExactError(error)
				if (this.generation !== startGen) this.exactPending = true
				continue
			}
			for (const sub of [...this.subscribers]) {
				if (!sub.active || this.disposed) continue
				try {
					const changed = sub.delivered === null || !this.rowsEqual(sub.delivered, fresh)
					if (!changed) continue
					const payload = fresh.map((row) => this.copyStored(row))
					await sub.next(payload)
					if (sub.active && !this.disposed) sub.delivered = fresh.map((row) => this.copyStored(row))
				} catch (error) {
					this.dirtyFlag = true
					if (sub.active && !this.disposed) this.reportSubscriberError(sub, error)
				}
			}
			if (this.generation !== startGen) this.exactPending = true
		} while (this.exactPending && !this.disposed && this.subscribers.size > 0)
	}

	private reportExactError(error: unknown): void {
		if (this.disposed) return
		for (const sub of [...this.subscribers]) {
			if (sub.active) this.reportSubscriberError(sub, error)
		}
	}
	private reportSubscriberError(sub: Subscriber<Entry>, error: unknown): void {
		if (!sub.active || this.disposed || !sub.onError) return
		try {
			sub.onError(error)
		} catch {
			/* error callback errors are isolated */
		}
	}

	private snapshotRow(row: Entry): Entry {
		if (this.snapshotFn) return this.snapshotFn(row)
		return defaultSnapshot(row) as Entry
	}
	private copyStored(row: Entry): Entry {
		return cloneGeneric(row) as Entry
	}
	private snapshotRows(rows: Entry[]): Entry[] {
		return rows.map((row) => this.snapshotRow(row))
	}
	private copyRows(rows: Entry[]): Entry[] {
		const snapshot = this.snapshotFn
		if (snapshot) return rows.map((row) => snapshot(row))
		return rows.map((row) => defaultSnapshot(row) as Entry)
	}
	private rowEqual(a: Entry, b: Entry): boolean {
		if (this.equalsFn) return this.equalsFn(a, b)
		return defaultEquals(a, b)
	}
	private rowsEqual(a: Entry[], b: Entry[]): boolean {
		if (a.length !== b.length) return false
		for (let i = 0; i < a.length; i++) if (!this.rowEqual(a[i], b[i])) return false
		return true
	}

	private keyOf(row: Entry): WatchKey {
		const key = this.keyFn!(row)
		if (typeof key !== 'string' && typeof key !== 'number') {
			throw new Error(
				`watch() key selector must return a string or number, received ${typeof key}.`
			)
		}
		return key
	}
	private validateKeys(rows: Entry[]): KeyMap<Entry> {
		const map: KeyMap<Entry> = new Map()
		if (!this.keyFn) return map
		for (const row of rows) {
			const key = this.keyOf(row)
			if (map.has(key)) {
				throw new Error(`watch() duplicate key ${JSON.stringify(key)} in result rows.`)
			}
			map.set(key, row)
		}
		return map
	}

	private acknowledge(startGen: number, snapshot: Entry[]): void {
		this.baseline = snapshot
		this.hasAck = true
		this.dirtyFlag = this.generation !== startGen
	}
	private failDirty(): void {
		this.dirtyFlag = true
	}

	private readRawSync(): Entry[] {
		return (this.view as SyncQueryable<Entry>).toArray()
	}
	private async readRawAsync(): Promise<Entry[]> {
		return (this.view as Queryable<Entry>).toArray()
	}
	private async readSnapshotAsync(): Promise<Entry[]> {
		const raw = await this.readRawAsync()
		const fresh = this.snapshotRows(raw)
		this.validateKeys(fresh)
		return fresh
	}

	private materializeSync<Result>(convert: (rows: Entry[]) => Result): Result {
		this.assertUsable()
		const startGen = this.generation
		try {
			const raw = this.readRawSync()
			const staged = this.snapshotRows(raw)
			this.validateKeys(staged)
			const result = convert(this.copyRows(raw))
			this.acknowledge(startGen, staged)
			return result
		} catch (error) {
			this.failDirty()
			throw error
		}
	}
	private async materializeAsync<Result>(
		convert: (rows: Entry[]) => Result | Promise<Result>
	): Promise<Result> {
		this.assertUsable()
		const startGen = this.generation
		try {
			const raw = await this.readRawAsync()
			const staged = this.snapshotRows(raw)
			this.validateKeys(staged)
			const result = await convert(this.copyRows(raw))
			this.acknowledge(startGen, staged)
			return result
		} catch (error) {
			this.failDirty()
			throw error
		}
	}

	private changedSync(): boolean {
		this.assertUsable()
		try {
			const fresh = this.snapshotRows(this.readRawSync())
			this.validateKeys(fresh)
			if (!this.hasAck) return true
			return !this.rowsEqual(this.baseline ?? [], fresh)
		} catch (error) {
			this.failDirty()
			throw error
		}
	}
	private async changedAsync(): Promise<boolean> {
		this.assertUsable()
		try {
			const fresh = await this.readSnapshotAsync()
			if (!this.hasAck) return true
			return !this.rowsEqual(this.baseline ?? [], fresh)
		} catch (error) {
			this.failDirty()
			throw error
		}
	}

	private diff(prior: Entry[], fresh: Entry[]): KeyedChanges<Entry> {
		if (this.keyFn) {
			const priorMap = this.validateKeys(prior)
			const freshMap = this.validateKeys(fresh)
			const added: Entry[] = []
			const updated: { before: Entry; after: Entry }[] = []
			const removed: Entry[] = []
			for (const row of fresh) {
				const key = this.keyOf(row)
				if (!priorMap.has(key)) {
					added.push(this.copyStored(row))
				} else {
					const before = priorMap.get(key) as Entry
					if (!this.rowEqual(before, row)) {
						updated.push({ before: this.copyStored(before), after: this.copyStored(row) })
					}
				}
			}
			for (const row of prior) {
				const key = this.keyOf(row)
				if (!freshMap.has(key)) removed.push(this.copyStored(row))
			}
			const priorKeys = prior.map((row) => this.keyOf(row))
			const freshKeys = fresh.map((row) => this.keyOf(row))
			const sameKey = (a: WatchKey, b: WatchKey): boolean =>
				a === b ||
				(typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b))
			const orderChanged =
				priorKeys.length !== freshKeys.length ||
				priorKeys.some((key, index) => !sameKey(key, freshKeys[index]))
			return {
				changed: added.length > 0 || removed.length > 0 || updated.length > 0 || orderChanged,
				added,
				removed,
				updated,
			}
		}
		if (this.rowsEqual(prior, fresh)) {
			return { changed: false, added: [], removed: [], updated: [] }
		}
		const used = new Array<boolean>(prior.length).fill(false)
		const added: Entry[] = []
		for (const row of fresh) {
			let match = -1
			for (let i = 0; i < prior.length; i++) {
				if (used[i]) continue
				if (this.rowEqual(prior[i], row)) {
					match = i
					break
				}
			}
			if (match >= 0) used[match] = true
			else added.push(this.copyStored(row))
		}
		const removed: Entry[] = []
		for (let i = 0; i < prior.length; i++) if (!used[i]) removed.push(this.copyStored(prior[i]))
		return { changed: true, added, removed, updated: [] }
	}

	private changesSync(): KeyedChanges<Entry> {
		this.assertUsable()
		const startGen = this.generation
		try {
			const fresh = this.snapshotRows(this.readRawSync())
			this.validateKeys(fresh)
			const prior = this.hasAck ? (this.baseline ?? []) : []
			const result = this.diff(prior, fresh)
			this.acknowledge(startGen, fresh)
			return result
		} catch (error) {
			this.failDirty()
			throw error
		}
	}
	private async changesAsync(): Promise<KeyedChanges<Entry>> {
		this.assertUsable()
		const startGen = this.generation
		try {
			const fresh = await this.readSnapshotAsync()
			const prior = this.hasAck ? (this.baseline ?? []) : []
			const result = this.diff(prior, fresh)
			this.acknowledge(startGen, fresh)
			return result
		} catch (error) {
			this.failDirty()
			throw error
		}
	}

	toArray(): any {
		return this.asyncFlavor
			? this.materializeAsync((rows) => rows)
			: this.materializeSync((rows) => rows)
	}
	toList(): any {
		return this.asyncFlavor
			? this.materializeAsync((rows) => rows)
			: this.materializeSync((rows) => rows)
	}
	toHashSet(): any {
		return this.asyncFlavor
			? this.materializeAsync((rows) => buildHashSet(rows))
			: this.materializeSync((rows) => buildHashSet(rows))
	}
	toDictionary<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): any {
		return this.asyncFlavor
			? this.materializeAsync((rows) => buildDictionary(rows, keySelector, elementSelector))
			: this.materializeSync((rows) => buildDictionary(rows, keySelector, elementSelector))
	}
	toLookup<Key, Element = Entry>(
		keySelector: (entry: Entry) => Key,
		elementSelector?: (entry: Entry) => Element
	): any {
		return this.asyncFlavor
			? this.materializeAsync((rows) => buildLookup(rows, keySelector, elementSelector))
			: this.materializeSync((rows) => buildLookup(rows, keySelector, elementSelector))
	}
	changed(): any {
		return this.asyncFlavor ? this.changedAsync() : this.changedSync()
	}
	changes(): any {
		return this.asyncFlavor ? this.changesAsync() : this.changesSync()
	}
}

const opaqueDependencyId = opaqueViewDependency(null).id

export function watch<Entry>(
	view: Queryable<Entry>,
	options?: WatchOptions<Entry>
): ObservedQuery<Entry>
export function watch<Entry>(
	view: SyncQueryable<Entry>,
	options?: WatchOptions<Entry>
): SyncObservedQuery<Entry>
export function watch<Entry>(
	view: Queryable<Entry> | SyncQueryable<Entry>,
	options: WatchOptions<Entry> = {}
): ObservedQuery<Entry> | SyncObservedQuery<Entry> {
	return new ObservedQueryImpl(view, options) as unknown as
		| ObservedQuery<Entry>
		| SyncObservedQuery<Entry>
}

export { VIEW_SOURCE }
