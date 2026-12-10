// biome-ignore-all lint/suspicious/noConsole: executable examples report via stdout
// Executable semantics examples for /collections/semantics.
// Each export is run by scripts/check-docs.mjs and linked from the guide.
// Run: node --import tsx apps/docs-site/examples/semantics.ts
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-order'
import '@linq.ts/core/mem-set'

export function laziness(): { composed: boolean; executed: boolean } {
	let executed = false
	const q = from([1, 2, 3]).where((n) => {
		executed = true
		return n > 1
	})
	const composed = !executed
	q.toArray()
	return { composed, executed }
}

export function repeatedEnumeration(): { arrays: number[]; arraysAgain: number[] } {
	const q = from([1, 2, 3]).where((n) => n > 1)
	const arrays = q.toArray()
	const arraysAgain = q.toArray()
	return { arrays, arraysAgain }
}

export function oneShotGenerator(): {
	first: number[]
	second: number[]
	rematerialized: number[]
} {
	function* gen(): Generator<number> {
		yield 1
		yield 2
		yield 3
	}
	const q = from(gen()).where((n) => n > 1)
	const first = q.toArray()
	// One-shot: the same iterable is consumed; enumerate a fresh source to repeat.
	const second = q.toArray()
	const rematerialized = from(gen())
		.where((n) => n > 1)
		.toArray()
	return { first, second, rematerialized }
}

export function equalityOrdering(): {
	valueEquality: boolean
	ordered: number[]
	syncTerminals: number[]
} {
	const probe = [
		{ left: [{ a: 1 }], right: [{ a: 1 }] },
		{ left: [{ a: 1 }], right: [{ a: 2 }] },
	]
	const valueEquality =
		JSON.stringify(from(probe[0].left).toArray()) ===
			JSON.stringify(from(probe[0].right).toArray()) &&
		JSON.stringify(from(probe[0].left).toArray()) !==
			JSON.stringify(from(probe[1].right).toArray()) &&
		from([{ a: 1 }, { a: 1 }, { a: 2 }])
			.distinct()
			.toArray().length === 2
	const ordered = from([3, 1, 2])
		.orderBy((n) => n)
		.toArray()
	// Sync terminals return plain values — no promise, no await.
	const syncTerminals = from([1, 2, 3])
		.where((n) => n > 1)
		.toArray()
	return { valueEquality, ordered, syncTerminals }
}

if (process.argv[1]?.endsWith('semantics.ts')) {
	const { runIsolatedCheck } = await import('./_check.js')
	runIsolatedCheck('semantics.laziness', laziness(), { composed: true, executed: true })
	runIsolatedCheck('semantics.repeated', repeatedEnumeration(), {
		arrays: [2, 3],
		arraysAgain: [2, 3],
	})
	const oneShot = oneShotGenerator()
	runIsolatedCheck('semantics.oneshot.first', oneShot.first, [2, 3])
	runIsolatedCheck('semantics.oneshot.rematerialized', oneShot.rematerialized, [2, 3])
	console.log(`semantics.oneshot.second: ${JSON.stringify(oneShot.second)}`)
	runIsolatedCheck('semantics.equality', equalityOrdering(), {
		valueEquality: true,
		ordered: [1, 2, 3],
		syncTerminals: [2, 3],
	})
}
