/**
 * CUD-free read entry for compiled sync `lq` templates (`@linq.ts/lq/emit-read-sync`).
 *
 * Re-exports the sync flavor `from` only — deliberately imports nothing
 * from `@linq.ts/core/mem-cud` or the write helpers, so a read-only bundle
 * importing this namespace stays CUD-free. The plugin splices this module
 * (not `./emit-sync`) for read-only output; write output uses the full
 * `./emit-sync` helpers alongside it.
 */

export { from } from '@linq.ts/core/sync'
