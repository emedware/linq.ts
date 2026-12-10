/**
 * Sync companion types for compiled-only `lq` projects (`@linq.ts/lq/sync-types`).
 *
 * Type-only (erased at compile): declaring `lq` as a global of type
 * `SyncLqTag` needs no `@linq.ts/lq` runtime import. The build plugin
 * (`./plugin`, `mode: 'compile'`) erases every language-valid template
 * at build time, so the global never needs a value in bundled output.
 * Language-invalid templates fail the build; validate-only consumers
 * import the runtime tag explicitly.
 *
 * Mirrors `LqResult` restricted to the sync flavor: read templates lower to
 * lazy `SyncQueryable`s, write templates to `SyncWriteOnlyQueryable`s.
 * Forward-compatible with the real sync entry (`add-sync-lq`): when `lqSync`
 * lands, it implements the `SyncLqTag` signature — only the backing import
 * changes.
 *
 * Everything a sync consumer needs lives here alongside the tag, so one
 * import covers the whole sync surface (no second import from
 * `@linq.ts/core/sync` for types): the sync table/store roots, the sync
 * result shapes, and the sync write-options helpers.
 */
import type {
	PendingWriteOptions,
	SyncMemStore,
	SyncMemTable,
	SyncQueryable,
	SyncWriteOnlyQueryable,
	WriteCommandOptions,
	WriteExecutor,
	WriteResultMode,
} from '@linq.ts/core'
export type SyncLqTag = <Output>(
	strings: TemplateStringsArray,
	...values: unknown[]
) => SyncQueryable<Output> | SyncWriteOnlyQueryable<Output>

export type {
	PendingWriteOptions,
	SyncMemStore,
	SyncMemTable,
	SyncQueryable,
	SyncWriteOnlyQueryable,
	WriteCommandOptions,
	WriteExecutor,
	WriteResultMode,
}
