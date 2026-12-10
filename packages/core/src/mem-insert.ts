/**
 * `mem-insert` feature installer (`@linq.ts/core/mem-insert`).
 *
 * Side-effect module: registers insert handlers for sync and async
 * execution behind the parser-free registry. Importing it once enables
 * `insert`/`insertGet` on both memory flavors. Idempotent and
 * order-independent.
 */
import type { WriteCommand } from './cud'
import { installMemFeature } from './mem-features'
import { runDirectInsert } from './mem-insert-impl'
import type { MemHandle } from './mem-sync'

installMemFeature('mem-insert', {
	'write-sync:insert': ((target: MemHandle<object>, command: WriteCommand<object, never>) =>
		runDirectInsert(
			target,
			command as Extract<WriteCommand<object, never>, { readonly kind: 'insert' }>
		)) as (...args: never[]) => unknown,
	'write-async:insert': ((target: MemHandle<object>, command: WriteCommand<object, never>) =>
		runDirectInsert(
			target,
			command as Extract<WriteCommand<object, never>, { readonly kind: 'insert' }>
		)) as (...args: never[]) => unknown,
})
