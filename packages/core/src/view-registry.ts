/**
 * Tiny signal registry shared by committed writers and the optional `watch`
 * entry. Split from `view-source` so write bundles only carry publish/subscribe
 * and read bundles carry nothing at all.
 */

type Listener = () => void
const registry = new WeakMap<object, Map<string, Set<Listener>>>()

/** Subscribe to published signals for one underlying collection/cache + table. */
export function subscribeViewSource(id: object, table: string, listener: Listener): () => void {
	let byTable = registry.get(id)
	if (!byTable) {
		byTable = new Map()
		registry.set(id, byTable)
	}
	let set = byTable.get(table)
	if (!set) {
		set = new Set()
		byTable.set(table, set)
	}
	set.add(listener)
	return () => {
		const current = registry.get(id)?.get(table)
		if (!current) return
		current.delete(listener)
		if (current.size === 0) byTable?.delete(table)
	}
}

/** Publish one committed change for an underlying collection/cache + table. */
export function publishViewSource(id: object, table = ''): void {
	const set = registry.get(id)?.get(table)
	if (!set || set.size === 0) return
	for (const listener of [...set]) {
		try {
			listener()
		} catch {
			/* source notifications must not break the writer */
		}
	}
}
