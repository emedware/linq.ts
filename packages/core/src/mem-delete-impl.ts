/**
 * `mem-delete` leaf: delete runners over live or staged collections.
 *
 * Matches are computed before any mutation. Flavor-neutral. Imports only
 * neutral leaves.
 */
import type { WriteCommand } from './cud'
import { assertSingle } from './mem-mutate-common'
import type { MemHandle } from './mem-sync'
import { cloneRow, toArrayPredicate } from './mem-sync'
import { publishViewSource } from './view-registry'

export function runArrayDelete<Target extends object>(
	rows: Target[],
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'delete' }>
): readonly Target[] {
	const predicate = toArrayPredicate(command.match)
	const indices: number[] = []
	rows.forEach((row, index) => {
		if (predicate(row)) indices.push(index)
	})
	assertSingle(command.expected, indices.length, 'delete')
	const removed = indices.map((index) => cloneRow(rows[index]))
	for (let k = indices.length - 1; k >= 0; k--) rows.splice(indices[k], 1)
	if (removed.length > 0) publishViewSource(rows)
	return removed
}

export function runSetDelete<Target extends object>(
	rows: Set<Target>,
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'delete' }>
): readonly Target[] {
	const predicate = toArrayPredicate(command.match)
	const matched: Target[] = []
	for (const row of rows) {
		if (predicate(row)) matched.push(row)
	}
	assertSingle(command.expected, matched.length, 'delete')
	const removed = matched.map(cloneRow)
	for (const row of matched) rows.delete(row)
	if (removed.length > 0) publishViewSource(rows)
	return removed
}

export function runDirectDelete<Target extends object>(
	target: MemHandle<Target>,
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'delete' }>
): readonly Target[] {
	if (target instanceof Set) return runSetDelete(target, command)
	return runArrayDelete(target as Target[], command)
}
