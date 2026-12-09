// End-user surface: in-memory store plus query roots.
//
// `from(...)` here is the mem overload — every object-collection root is a
// table (queryable + native write verbs), read-only otherwise. `mem` is the
// shared memory store; `from` is sugar over it. Also re-exports the
// `Queryable` shapes end-users program against, so this entry replaces
// `./query` for consumers.

export * from './bound-table'
export type {
	AExecutor,
	CUD,
	Match,
	Patch,
	Transaction,
	WriteCommand,
	WriteCommandSource,
	WriteTarget,
} from './cud'
export type {
	DestinationKeyShape,
	JoinAcrossDetailed as JoinAcrossDetailedResult,
	JoinAcrossInlineSpec,
	JoinAcrossLimits,
	JoinAcrossMetrics,
	JoinAcrossOptions,
	JoinAcrossSource,
	JoinAcrossStrategyKind,
	JoinPushdownCapable,
	NormalizedJoinLimits,
} from './join-across'
export {
	chooseJoinStrategy,
	destinationKeyShapeOf,
	estimateTransferBytes,
	joinAcross,
	joinAcrossDetailed,
	pushdownCapableOf,
} from './join-across'
export { MemStore, mem } from './mem'
export type { SyncMemTable } from './mem-cud'
export { DirectQueryable, empty, from, MemQueryable, range, repeat } from './mem-linq'
export type { MemHandle, SyncMemTableShell } from './mem-sync'
export { SyncMemStore, scalarCollectionKind } from './mem-sync'
export type { Await, SameFlavor } from './query'
export {
	asPredicate,
	assertIterableRoot,
	buildDictionary,
	buildHashSet,
	buildLookup,
	compareBy,
	elementAtOrDefaultImpl,
	firstOrDefaultImpl,
	InvalidOperationException,
	type IterableRoot,
	isSupportedPartialValue,
	type JoinKind,
	lastOrDefaultImpl,
	matchesSnapshot,
	normalizeOptionalPredicate,
	normalizePredicateToDbValue,
	normalizeRequiredPredicate,
	type Ordering,
	type Predicate,
	partialToDbValue,
	type Queryable,
	type QueryProvider,
	type SyncQueryable,
	singleOrDefaultImpl,
	snapshotPartial,
	snapshotToDbValue,
	stableKey,
	throwEmpty,
	throwMoreThanOne,
	throwOutOfRange,
	validateIndexArg,
} from './query'
export * from './store'
export * from './table'
export { WriteOnlyQueryable, writeOptions } from './write-only'
export type {
	PendingWriteOptions,
	WriteCommandOptions,
	WriteExecutor,
	WriteResultMode,
} from './write-only-common'
export {
	assertReadableQueryable,
	cloneSnapshot,
	isWriteOnlyQueryable,
	normalizeWriteOptions,
	throwRowsAfterCount,
	throwWriteCountPredicate,
	throwWriteOnlyUnsupported,
	WRITE_ONLY_QUERYABLE,
} from './write-only-common'
export { SyncWriteOnlyQueryable, writeOptionsSync } from './write-only-sync'
