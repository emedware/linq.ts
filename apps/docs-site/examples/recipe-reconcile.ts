// biome-ignore-all lint/suspicious/noConsole: executable examples report via stdout
// Reconcile source rows into a mutable table (labeled mutation recipe).
// MUTATES: patches the live `staff` array in place.
import { from } from '@linq.ts/core/sync'
import '@linq.ts/core/mem-merge'

export interface Staff {
	id: number
	active: boolean
}

export function freshStaff(): Staff[] {
	return [
		{ id: 1, active: false },
		{ id: 2, active: false },
	]
}

export const incoming: Staff[] = [
	{ id: 1, active: true },
	{ id: 3, active: true },
]

export function runOn(staff: Staff[]): { staff: Staff[]; affected: number } {
	const table = from(staff)
	const source = from(incoming)
	const affected = table.mergeFrom(source, (t, s) => t.id === s.id, {
		whenMatched: (_t, s) => ({ active: s.active }),
		whenNotMatched: (s) => ({ ...s }),
	})
	return { staff, affected }
}

// mergeFrom pairs 1:1 — id 2 has no source row, so it stays; id 3 is inserted.
export const expectedStaff: Staff[] = [
	{ id: 1, active: true },
	{ id: 2, active: false },
	{ id: 3, active: true },
]

if (process.argv[1]?.endsWith('recipe-reconcile.ts')) {
	const { runIsolatedCheck } = await import('./_check.js')
	const { staff, affected } = runOn(freshStaff())
	runIsolatedCheck('recipe-reconcile.staff', () => staff, expectedStaff)
	runIsolatedCheck('recipe-reconcile.affected', () => affected, 2)
}
