// Transparent-join-across entry is intentionally NOT in the default bundle.
// See `src/join-across-entry.ts` (config-only public surface).

export * from './bindings'
export * from './bound-table'
export * from './cross-join'
export * from './cud'
export * from './join-seam'
// Runner-free: `join-across` value exports are intentionally NOT re-exported
// here (transparent-join-across 2.2). Provide consumers reach cross-source
// joins through transparent `join()` only; the `@linq.ts/core/join-across`
// entry installs the runner and exposes `configureJoinAcross`.
export * from './join-spec'
export * from './lx-types'
export * from './mem'
export { runArrayDirectSync, runSetDirectSync } from './mem-direct-compat'
export { runArrayInsert, runSetInsert } from './mem-insert-impl'
// Single `from`: `mem`'s writable-root overloads; `mem-linq`'s read-only
// factory is intentionally excluded here to avoid the ambiguity.
export { DirectQueryable, empty, from, MemQueryable, range, repeat } from './mem-linq'
export type {
	assertScalarInsertable,
	assertSingle,
	materializeMergeSourceSync,
	resolvePatch,
} from './mem-mutate-common'
export * from './mem-sync'
export * from './operations'
export * from './parse'
export * from './pipeline'
export * from './query'
export * from './store'
export * from './table'
export * from './utils'
export * from './view-source'
export * from './write-only'
export * from './write-only-common'
export * from './write-only-sync'
