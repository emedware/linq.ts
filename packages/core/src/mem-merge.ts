/**
 * `mem-merge` feature installer (`@linq.ts/core/mem-merge`).
 *
 * Side-effect module: registers upsert/mergeFrom/deleteFrom handlers for
 * sync and async execution behind the parser-free registry. Importing it
 * once enables `upsert`/`upsertGet`, `mergeFrom`/`mergeFromGet`, and
 * `deleteFrom`/`deleteFromGet` on both memory flavors. The `deleteFrom`
 * diagnostic names `mem-merge`, never `mem-delete`. Idempotent and
 * order-independent.
 */
import type { WriteCommand } from './cud'
import { installMemFeature } from './mem-features'
import {
	runArrayDeleteFromAsync,
	runArrayMergeAsync,
	runDirectMergeSync,
	runDirectUpsert,
	runSetDeleteFromAsync,
	runSetMergeAsync,
} from './mem-merge-impl'
import type { MemHandle } from './mem-sync'

/**
 * Async merge/deleteFrom entry: the `write-async:*` slots dispatch here.
 * Sync merge/deleteFrom entry (`syncMerge`) dispatches to
 * `runDirectMergeSync`. Both stay behind the installer — sync bundles that
 * never import `mem-merge` (or the umbrella) keep no reference to either.
 */

function syncMerge<Target extends object, Source>(
	target: MemHandle<Target>,
	command: WriteCommand<Target, Source>
): readonly Target[] {
	return runDirectMergeSync(target, command)
}

async function asyncMerge<Target extends object, Source>(
	target: MemHandle<Target>,
	command: WriteCommand<Target, Source>
): Promise<readonly Target[]> {
	if (command.kind === 'upsert') return runDirectUpsert(target, command as never)
	if (target instanceof Set) {
		if (command.kind === 'mergeFrom')
			return runSetMergeAsync(target, command as never) as Promise<readonly Target[]>
		return runSetDeleteFromAsync(target, command as never) as Promise<readonly Target[]>
	}
	if (command.kind === 'mergeFrom')
		return runArrayMergeAsync(target as Target[], command as never) as Promise<readonly Target[]>
	return runArrayDeleteFromAsync(target as Target[], command as never) as Promise<readonly Target[]>
}

installMemFeature('mem-merge', {
	'write-sync:upsert': syncMerge as (...args: never[]) => unknown,
	'write-sync:mergeFrom': syncMerge as (...args: never[]) => unknown,
	'write-sync:deleteFrom': syncMerge as (...args: never[]) => unknown,
	'write-async:upsert': asyncMerge as (...args: never[]) => unknown,
	'write-async:mergeFrom': asyncMerge as (...args: never[]) => unknown,
	'write-async:deleteFrom': asyncMerge as (...args: never[]) => unknown,
})
