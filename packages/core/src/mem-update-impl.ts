/**
 * `mem-update` leaf: update runners over live or staged collections.
 *
 * Matches and function patches are computed before any mutation, so
 * callback errors and `expected: 'one'` rejections leave the target
 * untouched. Flavor-neutral. Imports only neutral leaves.
 */
import type { WriteCommand } from './cud'
import { assertSingle, resolvePatch } from './mem-mutate-common'
import type { MemHandle } from './mem-sync'
import { cloneRow, toArrayPredicate } from './mem-sync'

export function runArrayUpdate<Target extends object>(
	rows: Target[],
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'update' }>
): readonly Target[] {
	const predicate = toArrayPredicate(command.match)
	const indices: number[] = []
	rows.forEach((row, index) => {
		if (predicate(row)) indices.push(index)
	})
	assertSingle(command.expected, indices.length, 'update')
	const patches = indices.map((index) => resolvePatch(command.patch, rows[index]))
	indices.forEach((rowIndex, k) => {
		Object.assign(rows[rowIndex], patches[k])
	})
	return indices.map((index) => cloneRow(rows[index]))
}

export function runSetUpdate<Target extends object>(
	rows: Set<Target>,
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'update' }>
): readonly Target[] {
	const predicate = toArrayPredicate(command.match)
	const matched: Target[] = []
	for (const row of rows) {
		if (predicate(row)) matched.push(row)
	}
	assertSingle(command.expected, matched.length, 'update')
	const patches = matched.map((row) => resolvePatch(command.patch, row))
	matched.forEach((row, k) => {
		Object.assign(row, patches[k])
	})
	return matched.map(cloneRow)
}

export function runDirectUpdate<Target extends object>(
	target: MemHandle<Target>,
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'update' }>
): readonly Target[] {
	if (target instanceof Set) return runSetUpdate(target, command)
	return runArrayUpdate(target as Target[], command)
}
