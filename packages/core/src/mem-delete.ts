/**
 * `mem-delete` feature installer (`@linq.ts/core/mem-delete`).
 *
 * Side-effect module: registers delete handlers for sync and async
 * execution behind the parser-free registry. Importing it once enables
 * `delete`/`deleteGet` on both memory flavors. Idempotent and
 * order-independent.
 */
import type { WriteCommand } from './cud'
import { runDirectDelete } from './mem-delete-impl'
import { installMemFeature } from './mem-features'
import type { MemHandle } from './mem-sync'

installMemFeature('mem-delete', {
	'write-sync:delete': ((target: MemHandle<object>, command: WriteCommand<object, never>) =>
		runDirectDelete(
			target,
			command as Extract<WriteCommand<object, never>, { readonly kind: 'delete' }>
		)) as (...args: never[]) => unknown,
	'write-async:delete': ((target: MemHandle<object>, command: WriteCommand<object, never>) =>
		runDirectDelete(
			target,
			command as Extract<WriteCommand<object, never>, { readonly kind: 'delete' }>
		)) as (...args: never[]) => unknown,
})
