// Complete optional query methods: plugins own preparation and result construction.

import {
	runAggregate,
	runAvg,
	runMax,
	runMaxBy,
	runMin,
	runMinBy,
	runSum,
} from './mem-aggregate-impl'
import type { MemQueryContext } from './mem-query-context'

export function querySum<Entry>(
	this: MemQueryContext<Entry>,
	selector?: (entry: Entry) => number
): number {
	const sel = this.freeze(
		(selector ?? ((row: Entry) => row as unknown as number)) as unknown as (row: never) => unknown
	) as (row: Entry) => number
	return runSum(this.execute(), sel)
}

export function queryAvg<Entry>(
	this: MemQueryContext<Entry>,
	selector?: (entry: Entry) => number
): number {
	const sel = this.freeze(
		(selector ?? ((row: Entry) => row as unknown as number)) as unknown as (row: never) => unknown
	) as (row: Entry) => number
	return runAvg(this.execute(), sel)
}

export function queryAverage<Entry>(
	this: MemQueryContext<Entry>,
	selector?: (entry: Entry) => number
): number {
	return this.avg(selector as (entry: Entry) => number)
}

export function queryMin<Entry>(
	this: MemQueryContext<Entry>,
	selector?: (entry: Entry) => number
): number {
	const sel = this.freeze(
		(selector ?? ((row: Entry) => row as unknown as number)) as unknown as (row: never) => unknown
	) as (row: Entry) => number
	return runMin(this.execute(), sel)
}

export function queryMax<Entry>(
	this: MemQueryContext<Entry>,
	selector?: (entry: Entry) => number
): number {
	const sel = this.freeze(
		(selector ?? ((row: Entry) => row as unknown as number)) as unknown as (row: never) => unknown
	) as (row: Entry) => number
	return runMax(this.execute(), sel)
}

export function queryMinBy<Entry, Key>(
	this: MemQueryContext<Entry>,
	keySelector: (entry: Entry) => Key
): Entry | null {
	const sel = this.freeze(keySelector as unknown as (row: never) => unknown) as (
		entry: Entry
	) => Key
	return runMinBy(this.execute(), sel)
}

export function queryMaxBy<Entry, Key>(
	this: MemQueryContext<Entry>,
	keySelector: (entry: Entry) => Key
): Entry | null {
	const sel = this.freeze(keySelector as unknown as (row: never) => unknown) as (
		entry: Entry
	) => Key
	return runMaxBy(this.execute(), sel)
}

export function queryAggregate<Entry, Acc>(
	this: MemQueryContext<Entry>,
	seed: Acc,
	func: (acc: Acc, entry: Entry) => Acc,
	resultSelector?: (acc: Acc) => any
): any {
	return runAggregate(this.execute(), seed, func, resultSelector)
}
