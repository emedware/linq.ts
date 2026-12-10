// biome-ignore-all lint/suspicious/noConsole: executable examples report via stdout
// Deduplicate by key with a narrow feature import.
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-set'

export interface User {
	id: number
	email: string
}

export const users: User[] = [
	{ id: 1, email: 'a@example.com' },
	{ id: 2, email: 'a@example.com' },
	{ id: 3, email: 'b@example.com' },
]

export function run(): User[] {
	return from(users)
		.distinctBy((u) => u.email)
		.toArray()
}

export const expected: User[] = [
	{ id: 1, email: 'a@example.com' },
	{ id: 3, email: 'b@example.com' },
]

export function runNative(): User[] {
	const seen = new Set<unknown>()
	const out: User[] = []
	for (const u of users) {
		const key = u.email
		if (seen.has(key)) continue
		seen.add(key)
		out.push(u)
	}
	return out
}

if (process.argv[1]?.endsWith('recipe-dedup.ts')) {
	const { runIsolatedCheck } = await import('./_check.js')
	runIsolatedCheck('recipe-dedup', () => run(), expected)
}
