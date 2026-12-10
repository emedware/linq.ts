/**
 * Memory feature registry: ownership manifest + parser-free registration slots.
 *
 * The design.md ownership manifest lives here as code so BOTH the runtime
 * dispatch (optional-operation guards) and the LQ compiler (import injection)
 * share one source of truth without importing parser code.
 *
 * Base modules import ONLY this registry (leaf, no adapter imports).
 * Optional feature installers register flavor-neutral handlers behind their
 * slots. Base stays tree-shakeable: a slot with no installer throws the
 * actionable missing-plugin diagnostic.
 *
 * The operation->family requirement lookups (`featureForEmitOp`,
 * `featuresForEmitOp`, `collectEmitFeatures`, `featureForWriteKind`) also
 * live here so the packed LQ compiler reads them from the normal core
 * barrel — no separate `./mem-features` subpath to publish.
 */

/** Public subpath fragment for each memory feature (under `@linq.ts/core/`). */
export type MemFeatureId =
	| 'mem-order'
	| 'mem-set'
	| 'mem-group'
	| 'mem-join'
	| 'mem-aggregate'
	| 'mem-sequence'
	| 'mem-insert'
	| 'mem-update'
	| 'mem-delete'
	| 'mem-merge'
	| 'mem-transaction'

/** The full-memory umbrella (side-effect-only, no value exports). */
export const MEM_UMBRELLA = '@linq.ts/core/mem'

/** Bare-import specifier for a feature installer. */
export function memFeatureSpecifier(feature: MemFeatureId): string {
	return `@linq.ts/core/${feature}`
}

/**
 * Optional read operation -> owning feature. Every optional `Queryable` /
 * `SyncQueryable` method is listed here; the completeness test guards the
 * mapping against `method-names.ts` + `query.ts`.
 */
export const OPTIONAL_READ_OPERATIONS = [
	'orderBy',
	'orderByDescending',
	'thenBy',
	'thenByDescending',
	'order',
	'orderDescending',
	'distinct',
	'distinctBy',
	'union',
	'unionBy',
	'intersect',
	'intersectBy',
	'except',
	'exceptBy',
	'groupBy',
	'countBy',
	'aggregateBy',
	'toLookup',
	'join',
	'groupJoin',
	'sum',
	'avg',
	'average',
	'min',
	'max',
	'minBy',
	'maxBy',
	'aggregate',
	'concat',
	'append',
	'prepend',
	'reverse',
	'skipWhile',
	'takeWhile',
	'skipLast',
	'takeLast',
	'chunk',
	'zip',
	'defaultIfEmpty',
] as const

export type OptionalReadOperation = (typeof OPTIONAL_READ_OPERATIONS)[number]

/** Operation -> feature lookup (from design.md). */
export const READ_OPERATION_FEATURE: Readonly<Record<OptionalReadOperation, MemFeatureId>> = {
	orderBy: 'mem-order',
	orderByDescending: 'mem-order',
	thenBy: 'mem-order',
	thenByDescending: 'mem-order',
	order: 'mem-order',
	orderDescending: 'mem-order',
	distinct: 'mem-set',
	distinctBy: 'mem-set',
	union: 'mem-set',
	unionBy: 'mem-set',
	intersect: 'mem-set',
	intersectBy: 'mem-set',
	except: 'mem-set',
	exceptBy: 'mem-set',
	groupBy: 'mem-group',
	countBy: 'mem-group',
	aggregateBy: 'mem-group',
	toLookup: 'mem-group',
	join: 'mem-join',
	groupJoin: 'mem-join',
	sum: 'mem-aggregate',
	avg: 'mem-aggregate',
	average: 'mem-aggregate',
	min: 'mem-aggregate',
	max: 'mem-aggregate',
	minBy: 'mem-aggregate',
	maxBy: 'mem-aggregate',
	aggregate: 'mem-aggregate',
	concat: 'mem-sequence',
	append: 'mem-sequence',
	prepend: 'mem-sequence',
	reverse: 'mem-sequence',
	skipWhile: 'mem-sequence',
	takeWhile: 'mem-sequence',
	skipLast: 'mem-sequence',
	takeLast: 'mem-sequence',
	chunk: 'mem-sequence',
	zip: 'mem-sequence',
	defaultIfEmpty: 'mem-sequence',
}

/** Write command kind -> owning feature. `deleteFrom` maps to `mem-merge`. */
export const WRITE_COMMAND_FEATURE: Readonly<Record<string, MemFeatureId>> = {
	insert: 'mem-insert',
	update: 'mem-update',
	delete: 'mem-delete',
	upsert: 'mem-merge',
	mergeFrom: 'mem-merge',
	deleteFrom: 'mem-merge',
}

/** All narrow installer entry points. */
export const MEM_FEATURES: readonly MemFeatureId[] = [
	'mem-order',
	'mem-set',
	'mem-group',
	'mem-join',
	'mem-aggregate',
	'mem-sequence',
	'mem-insert',
	'mem-update',
	'mem-delete',
	'mem-merge',
	'mem-transaction',
]

/** Actionable missing-plugin error for a disabled optional read operation. */
export function missingReadFeatureError(operation: string): Error {
	const feature = (READ_OPERATION_FEATURE as Record<string, MemFeatureId | undefined>)[operation]
	const specifier = feature ? memFeatureSpecifier(feature) : MEM_UMBRELLA
	return new Error(
		`${operation}() is not enabled: add \`import '${specifier}'\` once ` +
			`(any file in the app) to enable the ${feature ?? 'memory'} family, ` +
			`or \`import '${MEM_UMBRELLA}'\` for the full memory engine.`
	)
}

/** Actionable missing-plugin error for a disabled write command kind. */
export function missingWriteFeatureError(operation: string, kind: string): Error {
	const feature = (WRITE_COMMAND_FEATURE as Record<string, MemFeatureId | undefined>)[kind]
	const specifier = feature ? memFeatureSpecifier(feature) : MEM_UMBRELLA
	return new Error(
		`${operation} requires the '${specifier}' feature: the '${kind}' command ` +
			`is not installed (import '${specifier}' or '${MEM_UMBRELLA}').`
	)
}

type Handler = (...args: never[]) => unknown

/**
 * Parser-free registration slots. Installers register flavor-neutral handlers;
 * registration is additive + idempotent (first wins), order-independent.
 */
const arrayOpSlots = new Map<string, Handler>()
const methodSlots = new Map<string, Handler>()
const writeSlots = new Map<string, Handler>()
const writeSyncSlots = new Map<string, Handler>()
const writeAsyncSlots = new Map<string, Handler>()
const installedFeatures = new Set<MemFeatureId>()

/** Whether a feature installer has run (idempotence probe, tests only). */
export function isMemFeatureInstalled(feature: MemFeatureId): boolean {
	return installedFeatures.has(feature)
}

/** @internal */
export function registerMemArrayOp(kind: string, handler: Handler): void {
	if (!arrayOpSlots.has(kind)) arrayOpSlots.set(kind, handler)
}

/** @internal */
export function memArrayOp(kind: string): Handler | undefined {
	return arrayOpSlots.get(kind)
}

/** @internal */
export function registerMemMethod(name: string, impl: Handler): void {
	if (!methodSlots.has(name)) methodSlots.set(name, impl)
}

/** @internal */
export function memMethod(name: string): Handler | undefined {
	return methodSlots.get(name)
}

/** Invoke a complete optional query method, preserving its query context. */
export function invokeMemMethod<Result>(query: unknown, name: string, args: unknown[]): Result {
	const method = memMethod(name)
	if (method === undefined) throw missingReadFeatureError(name)
	return method.apply(query, args as never[]) as Result
}

/** @internal */
export function registerMemWrite(kind: string, handler: Handler): void {
	if (!writeSlots.has(kind)) writeSlots.set(kind, handler)
}

/** @internal */
export function memWrite(kind: string): Handler | undefined {
	return writeSlots.get(kind)
}

/** @internal Register a sync write-command handler (first wins). */
export function registerMemWriteSync(kind: string, handler: Handler): void {
	if (!writeSyncSlots.has(kind)) writeSyncSlots.set(kind, handler)
}

/** @internal Look up an installed sync write-command handler. */
export function memWriteSync(kind: string): Handler | undefined {
	return writeSyncSlots.get(kind)
}

/** @internal Register an async write-command handler (first wins). */
export function registerMemWriteAsync(kind: string, handler: Handler): void {
	if (!writeAsyncSlots.has(kind)) writeAsyncSlots.set(kind, handler)
}

/** @internal Look up an installed async write-command handler. */
export function memWriteAsync(kind: string): Handler | undefined {
	return writeAsyncSlots.get(kind)
}

/**
 * Install every handler of one feature idempotently. Slot keys carry
 * prefixes: `array:<kind>`, `method:<name>`, `write:<command-kind>`,
 * `write-sync:<command-kind>`, `write-async:<command-kind>`.
 */
export function installMemFeature(
	feature: MemFeatureId,
	handlers: Readonly<Record<string, Handler>>
): void {
	installedFeatures.add(feature)
	for (const [slot, handler] of Object.entries(handlers)) {
		if (slot.startsWith('array:')) registerMemArrayOp(slot.slice(6), handler)
		else if (slot.startsWith('method:')) registerMemMethod(slot.slice(7), handler)
		else if (slot.startsWith('write:')) registerMemWrite(slot.slice(6), handler)
		else if (slot.startsWith('write-sync:')) registerMemWriteSync(slot.slice(11), handler)
		else if (slot.startsWith('write-async:')) registerMemWriteAsync(slot.slice(12), handler)
	}
}

/** Every registered slot, for bundle-attribution inspection (tests only). */
export function registeredMemSlots(): {
	array: string[]
	method: string[]
	write: string[]
	writeSync: string[]
	writeAsync: string[]
} {
	return {
		array: [...arrayOpSlots.keys()],
		method: [...methodSlots.keys()],
		write: [...writeSlots.keys()],
		writeSync: [...writeSyncSlots.keys()],
		writeAsync: [...writeAsyncSlots.keys()],
	}
}

/** Emitted read operation kinds the compiler maps to memory families. */
export type LqEmitOpKind =
	| 'orderby'
	| 'selectMany'
	| 'join'
	| 'leftJoin'
	| 'group'
	| 'selectInto'
	| 'select'
	| 'where'
	| 'let'
	| 'pass'

/**
 * Required sync memory feature for an emitted read op kind, or null for
 * base operations (no import needed). The compiler passes its structural
 * op kinds here — no generated-string heuristics, no keyword scans.
 */
export function featureForEmitOpKind(kind: LqEmitOpKind): MemFeatureId | null {
	switch (kind) {
		case 'orderby':
			return READ_OPERATION_FEATURE.orderBy
		case 'selectMany':
			return null // base API (design §1)
		case 'join':
			return READ_OPERATION_FEATURE.join
		case 'leftJoin':
			// `DefaultIfEmpty()` lowers through groupJoin + mem-sequence's
			// `defaultIfEmpty` helper. Both families required (see below).
			return null
		case 'group':
			return READ_OPERATION_FEATURE.groupBy
		case 'selectInto':
		case 'select':
		case 'where':
		case 'let':
		case 'pass':
			return null
	}
}

/**
 * Required sync memory features for one emitted read op kind (usually zero
 * or one; `leftJoin` needs two). Order: primary op first, helper second.
 */
export function featuresForEmitOpKind(kind: LqEmitOpKind): MemFeatureId[] {
	if (kind === 'leftJoin') {
		return [READ_OPERATION_FEATURE.groupJoin, READ_OPERATION_FEATURE.defaultIfEmpty]
	}
	const single = featureForEmitOpKind(kind)
	return single === null ? [] : [single]
}

/** Required sync memory feature for a write command kind. */
export function featureForWriteKind(kind: string): MemFeatureId {
	const feature = (WRITE_COMMAND_FEATURE as Record<string, MemFeatureId | undefined>)[kind]
	if (!feature) throw new Error(`lq: cannot compile write kind '${kind}': no owning memory feature`)
	return feature
}

/**
 * Union of required features across read op kinds, deduplicated in first-use
 * order. Base-only templates yield `[]` (no import needed).
 */
export function collectEmitFeatures(kinds: readonly LqEmitOpKind[]): MemFeatureId[] {
	const out: MemFeatureId[] = []
	for (const kind of kinds) {
		for (const feature of featuresForEmitOpKind(kind)) {
			if (!out.includes(feature)) out.push(feature)
		}
	}
	return out
}
