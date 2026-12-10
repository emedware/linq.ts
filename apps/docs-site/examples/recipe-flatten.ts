// biome-ignore-all lint/suspicious/noConsole: executable examples report via stdout
// Flatten nested tags per row (sync selectMany).
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-sequence'

export interface Customer {
	name: string
	tags: string[]
}

export const customers: Customer[] = [
	{ name: 'Ada', tags: ['a', 'b'] },
	{ name: 'Bo', tags: [] },
	{ name: 'Cy', tags: ['c'] },
]

export function run(): { name: string; tag: string }[] {
	return from(customers)
		.selectMany((c) => c.tags.map((tag) => ({ name: c.name, tag })))
		.toArray()
}

export const expected = [
	{ name: 'Ada', tag: 'a' },
	{ name: 'Ada', tag: 'b' },
	{ name: 'Cy', tag: 'c' },
]

export function runNative(): { name: string; tag: string }[] {
	return customers.flatMap((c) => c.tags.map((tag) => ({ name: c.name, tag })))
}

if (process.argv[1]?.endsWith('recipe-flatten.ts')) {
	const { runIsolatedCheck } = await import('./_check.js')
	runIsolatedCheck('recipe-flatten', () => run(), expected)
}
