import type { Await } from './query'

/**
 * Shared marker identifying deferred write commands. A class carries the
 * marker by defining this property (or symbol key) — the {@link isWriteOnlyQueryable}
 * probe and {@link assertReadableQueryable} guard consult the marker rather than
 * `instanceof`, so imported/generated bundles and provider wrappers cooperate
 * across module copies.
 *
 * Third-party read sources simply lack the marker and keep existing behavior.
 * Regular `Queryable` implementations MUST NOT define it.
 */
export const WRITE_ONLY_QUERYABLE = Symbol.for('linq.ts/write-only-source')

/** Result mode selected by the first supported terminal on a write source. */
export type WriteResultMode = 'count' | 'rows'

/**
 * Pending per-command write options (task 3.2).
 *
 * Reuses the shared CUD option fields where supported: `expected: 'one'`
 * cardinality, `allowFullTable` whole-table opt-in — plus an open
 * `extra` record for provider/version fields (e.g. expected record versions
 * from the `add-versioned-cud` change). Unknown keys and unavailable fields
 * reject as explicit validation errors when configured via `writeOptions()`.
 */
export interface WriteCommandOptions {
	/** Cardinality contract for update/delete (`expected: 'one'` rejects 0 or 2+ matches). */
	expected?: 'one'
	/** Whole-table opt-in for predicate-free update/delete (never implied). */
	allowFullTable?: boolean
	/** Provider/version-specific fields, validated by the executing provider. */
	extra?: Record<string, unknown>
}

/** Pending-options box shared by `writeOptions()` and the write executor. */
export interface PendingWriteOptions {
	options: WriteCommandOptions | null
}

/**
 * Validate and normalize a `writeOptions()` argument.
 *
 * @throws when the value is not an object, carries unknown top-level keys,
 * or carries `expected`/`allowFullTable` of the wrong shape. Version fields
 * ride in `extra` and are validated by the executing provider at dispatch.
 */
export function normalizeWriteOptions(options: unknown): WriteCommandOptions {
	if (options == null || typeof options !== 'object' || Array.isArray(options)) {
		throw new Error(
			`writeOptions() requires an options object with 'expected' | 'allowFullTable' | 'extra' fields.`
		)
	}
	const known = new Set(['expected', 'allowFullTable', 'extra'])
	for (const key of Object.keys(options as Record<string, unknown>)) {
		if (!known.has(key)) {
			throw new Error(
				`writeOptions() unknown option '${key}': supported fields are 'expected' | 'allowFullTable' | 'extra'.`
			)
		}
	}
	const raw = options as Partial<WriteCommandOptions>
	if (raw.expected !== undefined && raw.expected !== 'one') {
		throw new Error(
			`writeOptions() 'expected' must be 'one' when supplied, got ${String(raw.expected)}.`
		)
	}
	if (raw.allowFullTable !== undefined && typeof raw.allowFullTable !== 'boolean') {
		throw new Error(`writeOptions() 'allowFullTable' must be a boolean when supplied.`)
	}
	if (raw.extra !== undefined) {
		if (raw.extra == null || typeof raw.extra !== 'object' || Array.isArray(raw.extra)) {
			throw new Error(
				`writeOptions() 'extra' must be a record of provider-specific fields when supplied.`
			)
		}
	}
	return {
		...(raw.expected !== undefined ? { expected: raw.expected } : {}),
		...(raw.allowFullTable !== undefined ? { allowFullTable: raw.allowFullTable } : {}),
		...(raw.extra !== undefined ? { extra: { ...(raw.extra as Record<string, unknown>) } } : {}),
	}
}

/** Executor for one deferred write command, flavored by `Async` (`Async=false` runs synchronously). */
export interface WriteExecutor<Entry, Async extends boolean = true> {
	/**
	 * Run the command, returning the affected count. Must not execute more
	 * than once per source instance — the source, not the executor, owns
	 * single-execution.
	 */
	runCount(): Await<Async, number>
	/**
	 * Run the command, returning affected snapshots. `rows` mode caches the
	 * snapshots for later count-from-length; `count` mode never captures them.
	 */
	runRows(): Await<Async, readonly Entry[]>
}

/**
 * Whether `value` is a deferred write command (marker probe, not `instanceof`).
 */
export function isWriteOnlyQueryable(value: unknown): boolean {
	if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return false
	const marker = (value as Record<PropertyKey, unknown>)[WRITE_ONLY_QUERYABLE]
	// Direct marker (own or inherited) wins.
	if (marker === true) return true
	if (marker !== undefined) return false
	// Provider wrappers forward the marker as an own or inherited boolean.
	return (value as { isWriteOnly?: unknown }).isWriteOnly === true
}

/**
 * Reject write-only sources at any read/source ingestion boundary. Runs
 * before structural `Queryable` detection, iterable probes, automatic
 * materialization, or empty-source short circuits.
 *
 * @param source - candidate source about to be consumed
 * @param op - operator name used in the thrown message (e.g. `'from'`)
 * @throws when `source` carries the write-only marker (fresh or completed)
 */
export function assertReadableQueryable(source: unknown, op: string): void {
	if (isWriteOnlyQueryable(source)) {
		throw new Error(
			`${op}() does not accept a write-only queryable: ` +
				`commands execute once via count()/toArray()/await, and their ` +
				`cached results (if any) cannot feed another query. ` +
				`Materialize rows explicitly (await cmd.toArray()) and pass the array instead.`
		)
	}
}

/**
 * Shared trap for write-only unsupported members: one thrower for both
 * `WriteOnlyQueryable` and `SyncWriteOnlyQueryable`, preserving each
 * flavor's byte-identical message (async mentions `await`, sync does not).
 * The `Queryable`/`SyncQueryable` interfaces require the members, so each
 * class declares them as `declare name: Iface['name']` (erased, zero bytes) and a
 * single prototype loop per class installs the throwing stub — the method
 * name doubles as the error-message argument.
 */
export function throwWriteOnlyUnsupported(op: string, flavor: 'async' | 'sync'): never {
	throw new Error(
		`${op} is not supported on a write-only queryable: ` +
			(flavor === 'async'
				? `consume it with count(), toArray(), or await (affected count).`
				: `consume it with count() or toArray() (affected count/rows).`)
	)
}

/** Shared result-mode rejection: rows requested after count mode captured no snapshots. */
export function throwRowsAfterCount(): never {
	throw new Error(
		`toArray() after count() is not supported on a write-only queryable: ` +
			`count mode captures no row snapshots. Consume a new command for rows.`
	)
}

/** Shared predicate rejection: write commands count affected rows, never filter them. */
export function throwWriteCountPredicate(): never {
	throw new Error(
		`count(predicate) is not supported on a write-only queryable: ` +
			`the command already counted its affected rows; pass no predicate.`
	)
}

/**
 * Install `unsupported(name)` stubs on a prototype: one loop per class.
 * Skips names the class implements for real (`count`, `toArray`, `then`).
 * The error-message argument IS the method name — no per-method bodies.
 */
export function installUnsupportedStubs(proto: object, methods: readonly string[]): void {
	const table = proto as Record<PropertyKey, unknown>
	for (const name of methods) {
		if (!(name in table)) {
			table[name] = function (this: unknown, ..._args: unknown[]) {
				return (this as { unsupported(op: string): never }).unsupported(name)
			}
		}
	}
}

export function cloneSnapshot<Entry>(row: Entry): Entry {
	if (row !== null && typeof row === 'object') {
		const sc = (globalThis as { structuredClone?: <T>(value: T) => T }).structuredClone
		if (typeof sc === 'function') {
			try {
				return sc(row)
			} catch {
				// fall through to JSON clone
			}
		}
		return JSON.parse(JSON.stringify(row)) as Entry
	}
	return row
}
