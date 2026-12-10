// Transaction capability guards must not import the installer.
import { isMemFeatureInstalled, memFeatureSpecifier } from './mem-features'

/** Whether the `mem-transaction` installer has run (store shell probes this). */
export function isMemTransactionEnabled(): boolean {
	return isMemFeatureInstalled('mem-transaction')
}

/** Throw the actionable diagnostic when transaction support is not installed. */
export function assertMemTransactionEnabled(op: string): never | void {
	if (!isMemTransactionEnabled())
		throw new Error(
			`${op} requires the '${memFeatureSpecifier('mem-transaction')}' feature: memory transactions ` +
				`are not installed (import '${memFeatureSpecifier('mem-transaction')}' or '@linq.ts/core/mem').`
		)
}
