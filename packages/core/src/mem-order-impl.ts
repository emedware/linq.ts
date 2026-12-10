/**
 * `mem-order` leaf: flavor-neutral ordering implementation.
 *
 * Pure transform over iterables shared by sync `DirectQueryable` and async
 * `MemQueryable`. Imports only pure query helpers — never memory adapters.
 */
import { compareBy, type Ordering } from './query'

/** Buffer + stable sort by the order spec (flavor-neutral iterable transform). */
export function* runOrder<Entry>(
	upstream: Iterable<Entry>,
	op: { orders: Ordering<Entry>[] }
): Generator<Entry, void, void> {
	const buffered = [...upstream]
	buffered.sort((a, b) => compareBy(a, b, op.orders))
	yield* buffered
}
