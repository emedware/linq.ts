/**
 * Backward-compatible full-kind sync dispatchers (provide.ts surface).
 *
 * `runArrayDirectSync`/`runSetDirectSync` historically dispatched every
 * command kind. They now route through the same per-kind leaves as the
 * registry (no duplicated logic), throwing the missing-plugin diagnostic
 * when the kind's feature is not installed. No new code should import
 * these; prefer the narrow `mem-*` installers.
 */
import type { WriteCommand } from './cud'
import { memWriteSync, missingWriteFeatureError } from './mem-features'

export function runArrayDirectSync<Target extends object, Source>(
	rows: Target[],
	command: WriteCommand<Target, Source>
): readonly Target[] {
	const handler = memWriteSync(command.kind) as unknown as
		| ((target: Target[], command: WriteCommand<Target, Source>) => readonly Target[])
		| undefined
	if (handler === undefined) throw missingWriteFeatureError(`sync ${command.kind}`, command.kind)
	return handler(rows, command)
}

export function runSetDirectSync<Target extends object, Source>(
	rows: Set<Target>,
	command: WriteCommand<Target, Source>
): readonly Target[] {
	const handler = memWriteSync(command.kind) as unknown as
		| ((target: Set<Target>, command: WriteCommand<Target, Source>) => readonly Target[])
		| undefined
	if (handler === undefined) throw missingWriteFeatureError(`sync ${command.kind}`, command.kind)
	return handler(rows, command)
}
