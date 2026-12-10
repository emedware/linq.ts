/**
 * `mem-transaction` feature installer (`@linq.ts/core/mem-transaction`).
 *
 * Side-effect module: enables async memory transactions
 * (`beginTransaction`/`beginScopedTransaction`/`transaction()`) without
 * enabling any write command handler. Importing it once enables
 * transactions; operations inside a transaction still require their own
 * write plugins. Installing it alone enables no mutation handlers, and
 * missing-plugin errors inside a transaction follow normal rollback and
 * settlement behavior.
 *
 * The `MemTransaction` class itself stays in the async entry (`mem.ts`):
 * it is async-only (sync has no transaction API), so keeping it out of this
 * leaf lets the full umbrella stay free of async adapters in sync bundles.
 */
import { installMemFeature } from './mem-features'

export { assertMemTransactionEnabled, isMemTransactionEnabled } from './mem-transaction-guard'

installMemFeature('mem-transaction', {})
