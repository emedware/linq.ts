/**
 * `mem-aggregate` leaf: flavor-neutral reduction implementations.
 *
 * Pure folds over a materialized upstream. `empty` names the throwing
 * terminal for empty inputs (bound by the caller so this leaf stays
 * parser-free and adapter-free).
 */
import { throwEmpty } from './query'

export function runSum<Entry>(upstream: Iterable<Entry>, selector: (row: Entry) => number): number {
	let total = 0
	for (const row of upstream) total += selector(row)
	return total
}

export function runAvg<Entry>(upstream: Iterable<Entry>, selector: (row: Entry) => number): number {
	let total = 0
	let n = 0
	for (const row of upstream) {
		total += selector(row)
		n++
	}
	if (n === 0) throwEmpty('avg')
	return total / n
}

export function runMin<Entry>(upstream: Iterable<Entry>, selector: (row: Entry) => number): number {
	let best: number | null = null
	for (const row of upstream) {
		const v = selector(row)
		if (best === null || v < best) best = v
	}
	if (best === null) throwEmpty('min')
	return best
}

export function runMax<Entry>(upstream: Iterable<Entry>, selector: (row: Entry) => number): number {
	let best: number | null = null
	for (const row of upstream) {
		const v = selector(row)
		if (best === null || v > best) best = v
	}
	if (best === null) throwEmpty('max')
	return best
}

export function runMinBy<Entry, Key>(
	upstream: Iterable<Entry>,
	key: (entry: Entry) => Key
): Entry | null {
	let best: Entry | null = null
	let bestK: Key | null = null
	for (const row of upstream) {
		const k = key(row)
		if (
			best === null ||
			(k as unknown as number | string) < (bestK as unknown as number | string)
		) {
			best = row
			bestK = k
		}
	}
	return best
}

export function runMaxBy<Entry, Key>(
	upstream: Iterable<Entry>,
	key: (entry: Entry) => Key
): Entry | null {
	let best: Entry | null = null
	let bestK: Key | null = null
	for (const row of upstream) {
		const k = key(row)
		if (
			best === null ||
			(k as unknown as number | string) > (bestK as unknown as number | string)
		) {
			best = row
			bestK = k
		}
	}
	return best
}

export function runAggregate<Entry, Acc>(
	upstream: Iterable<Entry>,
	seed: Acc,
	func: (acc: Acc, entry: Entry) => Acc,
	resultSelector: ((acc: Acc) => unknown) | undefined
): unknown {
	let acc = seed
	for (const row of upstream) acc = func(acc, row)
	return resultSelector ? resultSelector(acc) : acc
}
