// `@linq.ts/idb/durable-batches` — optional IndexedDB journal storage for
// durable client batches (add-durable-client-batches). Browser-only graph:
// IDB storage + shared-transaction helpers. Pair with the provider-neutral
// executor in `@linq.ts/core/durable-batches`; the cached store
// (`@linq.ts/idb/cache`) uses the same journal internally.

export type {
	DurableBatchEnvelope,
	DurableBatchExecutor,
	DurableBatchExecutorImpl,
	DurableBatchOutcome,
	DurableBatchPrepareInput,
	DurableBatchScope,
	DurableBatchState,
	DurableBatchStorage,
} from '@linq.ts/core/durable-batches'
export {
	createDurableBatchEnvelope,
	createDurableBatchExecutor,
	DURABLE_BATCH_ENVELOPE_VERSION,
	DurableBatchRegistry,
	DurableOutcomeExpiredError,
	isSupportedDurableEnvelope,
	serializeDurablePayload,
	validateDurableBatchEnvelope,
} from '@linq.ts/core/durable-batches'
export {
	createIdbDurableBatchStorage,
	DURABLE_JOURNAL_STORE,
	durableJournalDbConfig,
	IdbDurableBatchStorage,
} from './durable-store'
export type { SharedIdbTransaction } from './shared'
export { IdbScopeError, runSharedIdbTransaction } from './shared'
export type { IndexedDbConfig } from './types'
