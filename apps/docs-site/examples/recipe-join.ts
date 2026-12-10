// biome-ignore-all lint/suspicious/noConsole: executable examples report via stdout
// Join two arrays with a narrow feature import.
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-join'

export interface User {
	id: number
	name: string
	deptId: number
}
export interface Dept {
	id: number
	name: string
}

export const users: User[] = [
	{ id: 1, name: 'Alice', deptId: 10 },
	{ id: 2, name: 'Bob', deptId: 20 },
]

export const departments: Dept[] = [
	{ id: 10, name: 'HR' },
	{ id: 20, name: 'IT' },
]

export function run(): { user: string; dept: string | null }[] {
	return from(users)
		.join(
			departments,
			(u) => u.deptId,
			(d) => d.id,
			(u, d) => ({ user: u.name, dept: d?.name ?? null })
		)
		.toArray()
}

export const expected = [
	{ user: 'Alice', dept: 'HR' },
	{ user: 'Bob', dept: 'IT' },
]

if (process.argv[1]?.endsWith('recipe-join.ts')) {
	const { runIsolatedCheck } = await import('./_check.js')
	runIsolatedCheck('recipe-join', () => run(), expected)
}
