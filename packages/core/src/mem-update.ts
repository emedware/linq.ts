/**
 * `mem-update` feature installer (`@linq.ts/core/mem-update`).
 *
 * Side-effect module: registers update handlers for sync and async
 * execution behind the parser-free registry. Importing it once enables
 * `update`/`updateGet` on both memory flavors. Idempotent and
 * order-independent.
 */
import type { WriteCommand } from './cud'
import { installMemFeature } from './mem-features'
import type { MemHandle } from './mem-sync'
import { runDirectUpdate } from './mem-update-impl'

installMemFeature('mem-update', {
	'write-sync:update': ((target: MemHandle<object>, command: WriteCommand<object, never>) =>
		runDirectUpdate(
			target,
			command as Extract<WriteCommand<object, never>, { readonly kind: 'update' }>
		)) as (...args: never[]) => unknown,
	'write-async:update': ((target: MemHandle<object>, command: WriteCommand<object, never>) =>
		runDirectUpdate(
			target,
			command as Extract<WriteCommand<object, never>, { readonly kind: 'update' }>
		)) as (...args: never[]) => unknown,
})
