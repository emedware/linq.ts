/**
 * Combined-features fixture: ordering + grouping + an insert of even numbers
 * via `@linq.ts/core/sync`. The sync compiler injects `mem-order`,
 * `mem-group`, and `mem-insert` only — grouping/set/join/aggregate and
 * sibling writes stay excluded. Exercises the mixed-template union path.
 */

const source = new Set([1, 2, 3, 4, 5, 6, 7, 8])
const target = new Set<{ n: number }>()

// Fixture entry point pieces below print their benchmark results
// (biome: intentional console).
const inserted = lq`insert in ${target} from e in ${source} where e % 2 === 0 select { n: e }`
inserted.count()

// Grouping + ordering over the inserted rows (one template, two families).
const rows =
	lq`from r in ${target} orderby r.n group r by r.n into g select { k: g.key }`.toArray() as {
		k: number
	}[]
// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
console.log(rows.map((r) => r.k).join(','))

// Module marker: keeps this entry's top-level `const source` out of the
// shared global script scope so sibling entries can declare their own.
export {}
