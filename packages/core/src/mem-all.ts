/**
 * `mem` umbrella installer (`@linq.ts/core/mem`).
 *
 * Side-effect-only module: imports every memory feature installer above,
 * enabling all read/write/transaction families with one bare import. It
 * exports no query API and stays distinct from the `mem` store value
 * exported by `@linq.ts/core`. Cross-provider `join-across` stays
 * independent and is not installed here. Order-independent with narrow
 * imports: registration is additive and idempotent (first wins).
 */
import './mem-aggregate'
import './mem-delete'
import './mem-group'
import './mem-insert'
import './mem-join'
import './mem-merge'
import './mem-order'
import './mem-sequence'
import './mem-set'
import { isMemFeatureInstalled } from './mem-features'
import { assertMemTransactionEnabled } from './mem-transaction-guard'
import './mem-transaction'
import './mem-update'

/**
 * The transaction installer registers no handlers (empty slot map), so a
 * bare import looks side-effect-free to the bundler. Referencing the guard
 * (which reads the slot map) through a retained conditional keeps the import
 * load-bearing without adding public value exports.
 */
if (isMemFeatureInstalled('mem-transaction')) assertMemTransactionEnabled('mem')
