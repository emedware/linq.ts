/**
 * Negative control for the `+mem-cud` verbs variant: same even-number insert
 * as `main-cud.ts` but WITHOUT the `@linq.ts/core/mem-cud` side-effect
 * import. `from` over Array/Set still yields the live table shell, but its
 * `doExecute` throws the opt-in error -- writes fail loudly, never silently.
 * Tests execute this entry and assert it throws.
 *
 * NOTE: the write target MUST be wrapped with sync `from(...)` -- tables
 * carry the write binding, raw `Set`s do not (auto-wrap only applies to the
 * runtime/emit paths, not to hand-built targets).
 *
 * `from` over Array/Set always yields the live table shell — readable, with
 * the CUD verbs (`insert`/`update`/`...`) present on the type. Without the
 * `@linq.ts/core/mem-cud` side-effect import the shell's `doExecute` throws
 * the opt-in error, so `insert` below throws loudly, never silently.
 */

import { from } from '@linq.ts/core/sync'

const source = new Set([1, 2, 3, 4, 5, 6, 7, 8])
const target = new Set<number>()

// Fixture entry point pieces below print their benchmark results
// (biome: intentional console).
const evens = from(source)
	.where((e) => e % 2 === 0)
	.toArray()
const inserted = from(target).insert(evens)
void inserted

// Fixture entry point: display the result (biome: intentional console).
// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
console.log(
	from(target)
		.orderBy((n) => n)
		.toArray()
		.join(',')
)
