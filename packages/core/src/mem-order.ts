/**
 * `mem-order` feature installer (`@linq.ts/core/mem-order`).
 *
 * Side-effect module: registers the `order` array-op handler behind the
 * parser-free registry. Importing it once (any file in the app) enables
 * `orderBy`/`orderByDescending`/`thenBy`/`thenByDescending`/`order`/`orderDescending`
 * on both sync and async memory roots. Idempotent and order-independent.
 */
import { installMemFeature } from './mem-features'
import { runOrder } from './mem-order-impl'

installMemFeature('mem-order', {
	'array:order': runOrder as (...args: never[]) => unknown,
})
