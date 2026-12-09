/**
 * CUD-free read entry for compiled async `lq` templates (`@linq.ts/lq/emit-read`).
 *
 * Re-exports the async flavor `from` only — deliberately imports nothing
 * from the write helpers, so a read-only bundle importing this namespace
 * stays free of write machinery. The plugin splices this module (not
 * `./emit`) for read-only output; write output uses the full `./emit`
 * helpers alongside it.
 */

export { from } from '@linq.ts/core'
