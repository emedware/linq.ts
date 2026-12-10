/**
 * Missing-read control: ordering invoked WITHOUT any plugin import. Reads
 * work, but the optional `orderBy` must report the exact `mem-order` import
 * before enumerating the source — and the bundle must carry no ordering,
 * grouping, join, or write implementation.
 */
import { from } from '@linq.ts/core/sync'

const source = new Set([3, 1, 2])

try {
	from(source)
		.orderBy((n) => n)
		.toArray()
	// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
	console.log('NO-THROW')
} catch (e) {
	// biome-ignore lint/suspicious/noConsole: fixture prints its benchmark result
	console.log(`THREW:${(e as Error).message}`)
}
