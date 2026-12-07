// Browser-first IndexedDB provider: same QuerySource surface as in-memory/Knex.
// See README.md for usage; design in openspec/changes/add-indexeddb-provider.

export {
	IndexedDbStore,
	IndexedDbTransaction,
} from './provider'
export { IndexedDbQuerySource } from './source'
export { IndexedDbTable } from './table'
export type {
	IndexedDbConfig,
	IndexedDbDiagnostics,
	IndexedDbIndexDecl,
	IndexedDbStoreDecl,
} from './types'
