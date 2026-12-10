/**
 * Missing-write control: a native insert WITHOUT any write plugin import.
 * The shell's `doExecute` must report the exact `mem-insert` import and
 * leave the target unchanged — and the bundle must carry no write
 * implementation at all.
 */
import { from } from '@linq.ts/core/sync'

const target = new Set<number>([1])

try {
	from(target).insert([2])
	// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
	console.log('NO-THROW')
} catch (e) {
	// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
	console.log(`THREW:${(e as Error).message}`)
}
// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
console.log(`ROWS:${[...target].join(',')}`)
