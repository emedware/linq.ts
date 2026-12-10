/**
 * Insert-only fixture: one compiled sync `lq` insert of even numbers from a
 * source `Set<number>` into a target `Set<number>` via
 * `@linq.ts/core/sync`, then display the result. The sync compiler injects
 * `mem-insert` only (no update/delete/merge, no optional reads) — the
 * narrow-write bundle excludes sibling write planners.
 *
 * NOTE: the write target MUST be wrapped with sync `from(...)` — tables
 * carry the write binding, raw `Set`s do not (auto-wrap only applies to the
 * runtime/emit paths, not to hand-built targets).
 *
 * Scalar targets take scalar selects (`select e`); object tables keep the
 * object-literal rule (`select { … }`). Kind mismatch (scalar rows into an
 * object table) throws at execution, same as the runtime tag.
 */

const source = new Set([1, 2, 3, 4, 5, 6, 7, 8])
const target = new Set<number>()

// Fixture entry point pieces below print their benchmark results
// (biome: intentional console).
const inserted = lq`insert in ${target} from e in ${source} where e % 2 === 0 select e`
inserted.count()

// Fixture entry point: display the result (biome: intentional console).
// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
console.log(lq`from n in ${target} select n`.toArray().join(','))

// Module marker: keeps this entry's top-level `const source` out of the
// shared global script scope so sibling entries can declare their own.
export {}
