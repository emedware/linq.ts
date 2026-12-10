// biome-ignore-all lint/suspicious/noConsole: executable examples report via stdout
// Deterministic paging: order first, then skip/take.
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-order'

export interface User {
	id: number
	age: number
}

export const users: User[] = [
	{ id: 1, age: 30 },
	{ id: 2, age: 22 },
	{ id: 3, age: 27 },
	{ id: 4, age: 25 },
]

export function run(): User[] {
	return from(users)
		.orderBy((u) => u.age)
		.skip(1)
		.take(2)
		.toArray()
}

export const expected: User[] = [
	{ id: 4, age: 25 },
	{ id: 3, age: 27 },
]

if (process.argv[1]?.endsWith('recipe-paging.ts')) {
	const { runIsolatedCheck } = await import('./_check.js')
	runIsolatedCheck('recipe-paging', () => run(), expected)
}
