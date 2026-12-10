/**
 * Read-only root adapter for compiled sync templates. Raw iterables become
 * readable views without loading table shells or write validation; existing
 * queryables pass through unchanged. Write helpers retain normal sync tables.
 */
export { from } from '@linq.ts/core/sync-read'
