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
export type { MemHandle, SyncMemTable } from './mem'
export { fromScalar, MemStore, mem, SyncMemStore, scalarCollectionKind } from './mem'
export { DirectQueryable, empty, from, MemQueryable, range, repeat } from './mem-linq'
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
export type {
	PendingWriteOptions,
	SyncWriteOnlyQueryable,
	WriteCommandOptions,
	WriteExecutor,
	WriteResultMode,
} from './write-only'
export {
	assertReadableQueryable,
	cloneSnapshot,
	isWriteOnlyQueryable,
	normalizeWriteOptions,
	WRITE_ONLY_QUERYABLE,
	WriteOnlyQueryable,
	writeOptions,
	writeOptionsSync,
} from './write-only'
