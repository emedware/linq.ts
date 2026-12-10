/**
 * Ordering-only fixture: `from`/`orderby`/`select` over in-memory sets via
 * `@linq.ts/core/sync`. The sync compiler injects `mem-order` only (no
 * other read family, no writes) — verified in `test/bundle.test.mjs`.
 */
const source = new Set([1, 2, 3, 4, 5, 6, 7, 8])

// Fixture entry point: display the result (biome: intentional console).
// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
console.log(lq`from n in ${source} orderby n select n`.toArray().join(','))

// Module marker: keeps this entry's top-level `const source` out of the
// shared global script scope so sibling entries can declare their own.
export {}
