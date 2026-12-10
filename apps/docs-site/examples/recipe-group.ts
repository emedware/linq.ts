// biome-ignore-all lint/suspicious/noConsole: executable examples report via stdout
// Group and aggregate with narrow feature imports.
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-group'
import '@linq.ts/core/mem-aggregate'

export interface User {
	name: string
	department: string
	age: number
}

export const users: User[] = [
	{ name: 'Alice', department: 'HR', age: 30 },
	{ name: 'Bob', department: 'IT', age: 22 },
	{ name: 'Cara', department: 'HR', age: 26 },
]

export function run(): { dept: string; n: number; avg: number }[] {
	return from(users)
		.groupBy(
			(u) => u.department,
			(dept, rows) => ({ dept, n: rows.count(), avg: rows.average((u) => u.age) })
		)
		.toArray()
		.sort((a, b) => (a.dept < b.dept ? -1 : 1))
}

export const expected = [
	{ dept: 'HR', n: 2, avg: 28 },
	{ dept: 'IT', n: 1, avg: 22 },
]

if (process.argv[1]?.endsWith('recipe-group.ts')) {
	const { runIsolatedCheck } = await import('./_check.js')
	runIsolatedCheck('recipe-group', () => run(), expected)
}
