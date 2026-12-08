/**
 * One compiled sync `lq` command: insert even numbers from a source
 * `Set<number>` into a target `Set<number>` via `@linq.ts/core/sync`, then
 * display the result. Applied per `packages/lq/skills/build/SKILL.md` §3
 * (fake-sync pattern): the plugin compiles the template away; no `@linq.ts/lq`
 * runtime import.
 *
 * Scalar targets take scalar selects (`select e`); object tables keep the
 * object-literal rule (`select { … }`). Kind mismatch (scalar rows into an
 * object table) throws at execution, same as the runtime tag.
 */
import { fromScalar } from '@linq.ts/core/sync'

const source = new Set([1, 2, 3, 4, 5, 6, 7, 8])
const target = new Set<number>()
const targets = fromScalar(target)

const inserted = lq`insert in ${targets} from e in ${source} where e % 2 === 0 select e`
await inserted.count()

// Fixture entry point: display the result (biome: intentional console).
// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
console.log(lq`from n in ${targets} orderby n select n`.toArray().join(','))
