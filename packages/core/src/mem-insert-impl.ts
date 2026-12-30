/**
 * `mem-insert` leaf: insert runners over live or staged collections.
 *
 * Flavor-neutral: sync and async inserts run synchronously (no source to
 * materialize). Imports only neutral leaves — never adapter classes.
 */
import type { WriteCommand } from './cud'
import { assertScalarInsertable } from './mem-mutate-common'
import type { MemHandle } from './mem-sync'
import { cloneRow } from './mem-sync'
import { publishViewSource } from './view-registry'

/** Insert-only array path: no merge/deleteFrom planner in the closure. */
export function runArrayInsert<Target extends object>(
	rows: Target[],
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'insert' }>
): readonly Target[] {
	assertScalarInsertable(command, rows)
	const stored = command.rows.map(cloneRow)
	rows.push(...stored)
	publishViewSource(rows)
	return stored.map(cloneRow)
}

/** Insert-only Set path: no merge/deleteFrom planner in the closure. */
export function runSetInsert<Target extends object>(
	rows: Set<Target>,
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'insert' }>
): readonly Target[] {
	assertScalarInsertable(command, rows)
	const stored = command.rows.map(cloneRow)
	for (const row of stored) rows.add(row)
	publishViewSource(rows)
	return stored.map(cloneRow)
}

/** Insert-only dispatch: no merge/deleteFrom planner in the closure. */
export function runDirectInsert<Target extends object>(
	target: MemHandle<Target>,
	command: Extract<WriteCommand<Target, never>, { readonly kind: 'insert' }>
): readonly Target[] {
	if (target instanceof Set) return runSetInsert(target, command)
	return runArrayInsert(target as Target[], command)
}
