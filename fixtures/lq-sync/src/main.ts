/**
 * Base-only fixture: plain `from`/`where`/`select` over in-memory sets via
 * `@linq.ts/core/sync` (no ordering, no writes). The sync compiler injects
 * NO feature imports for base-only reads — the bundle must carry neither
 * optional read implementations nor any write machinery.
 */
const source = new Set([1, 2, 3, 4, 5, 6, 7, 8])

// Fixture entry point: display the result (biome: intentional console).
// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
console.log(lq`from n in ${source} where n > 2 select n`.toArray().join(','))

// Module marker: keeps this entry's top-level `const source` out of the
// shared global script scope so sibling entries can declare their own.
export {}
