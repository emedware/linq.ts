/**
 * One compiled sync `lq` command: insert even numbers from a source `Set`
 * into a target `Set` via `@linq.ts/core/sync`, then display the result.
 * Applied per `packages/lq/skills/build/SKILL.md` §3 (fake-sync pattern):
 * the plugin compiles the template away; no `@linq.ts/lq` runtime import.
 *
 * NOTE: a write `select` must project object rows (`select { n: e.n }`) —
 * scalar `select e` is rejected for inserts, same rule as the runtime tag.
 */
import { from } from '@linq.ts/core/sync'

const source = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ n })))
const target = new Set<{ n: number }>()
const targets = from(target)

const inserted = lq`insert in ${targets} from e in ${source} where e.n % 2 === 0 select { n: e.n }`
await inserted.count()

// Fixture entry point: display the result (biome: intentional console).
// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
console.log(lq`from n in ${targets} orderby n.n select n.n`.toArray().join(','))
