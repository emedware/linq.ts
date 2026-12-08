// Browser-first IndexedDB provider: same Queryable surface as in-memory/Knex.
// See README.md for usage; design in openspec/changes/add-indexeddb-provider.

export type { DbLeaf, KeyRangePlan } from './keyrange'
export {
	countLeaves,
	describePlan,
	extractKeyRange,
} from './keyrange'
export {
	IndexedDbStore,
	IndexedDbTransaction,
} from './provider'
export { IndexedDbQueryable } from './source'
export { IndexedDbTable } from './table'
export type {
	IndexedDbConfig,
	IndexedDbDiagnostics,
	IndexedDbIndexDecl,
	IndexedDbStoreDecl,
} from './types'
