// biome-ignore-all lint/suspicious/noConsole: executable examples report via stdout
// Collection quickstart source: sync filter + project over a literal input.
// No optional plugin, no async, no lq, no store setup.
// Executed in isolation: node --import tsx apps/docs-site/examples/collections-quickstart.ts
import { from } from '@linq.ts/core/sync'

export interface User {
	id: number
	name: string
	age: number
}

export const users: User[] = [
	{ id: 1, name: 'Alice', age: 30 },
	{ id: 2, name: 'Bob', age: 22 },
	{ id: 3, name: 'Cara', age: 27 },
]

export function run(): string[] {
	return from(users)
		.where((u) => u.age > 25)
		.select((u) => u.name)
		.toArray()
}

export const expected: string[] = ['Alice', 'Cara']

if (process.argv[1]?.endsWith('collections-quickstart.ts')) {
	const actual = run()
	const ok = JSON.stringify(actual) === JSON.stringify(expected) && Array.isArray(actual)
	console.log(JSON.stringify(actual))
	if (!ok) {
		console.error(`MISMATCH expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`)
		process.exit(1)
	}
}
