// End-user surface: in-memory store plus query roots.
//
// `from(...)` here is the mem overload — every object-collection root is a
// table (queryable + native write verbs), read-only otherwise. `mem` is the
// shared memory store; `from` is sugar over it. Also re-exports the
// `QuerySource` shapes end-users program against, so this entry replaces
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
export * from './mem'
export { DirectQuerySource, empty, MemQuerySource, range, repeat } from './mem-linq'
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
	type IndexedPredicate,
	InvalidOperationException,
	type IterableRoot,
	isSupportedPartialValue,
	type JoinKind,
	lastOrDefaultImpl,
	matchesSnapshot,
	normalizeIndexedPredicate,
	normalizeOptionalPredicate,
	normalizePredicateToDbValue,
	normalizeRequiredPredicate,
	type Ordering,
	type Predicate,
	partialToDbValue,
	type QueryProvider,
	type QuerySource,
	type SyncQuerySource,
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
export type {
	PendingWriteOptions,
	SyncWriteOnlyQuerySource,
	WriteCommandOptions,
	WriteExecutor,
	WriteResultMode,
} from './write-only'
export {
	assertReadableSource,
	cloneSnapshot,
	isWriteOnlySource,
	normalizeWriteOptions,
	WRITE_ONLY_SOURCE,
	WriteOnlyQuerySource,
	writeOptions,
	writeOptionsSync,
} from './write-only'
