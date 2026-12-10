/**
 * Shared brand identifying table roots. A class carries the brand by
 * defining this property (or symbol key) — the {@link isTable} probe and
 * LQ write dispatch consult the brand rather than `instanceof`, so
 * imported/generated bundles and provider wrappers cooperate across
 * module copies.
 *
 * Third-party read sources simply lack the brand and keep existing behavior.
 * Regular `Queryable` implementations MUST NOT define it.
 */
export const TABLE_SOURCE = Symbol.for('linq.ts/table-source')

/**
 * Whether `value` is a table root (brand probe, not `instanceof`).
 */
export function isTable(value: unknown): boolean {
	if (value == null || (typeof value !== 'object' && typeof value !== 'function')) return false
	const marker = (value as Record<PropertyKey, unknown>)[TABLE_SOURCE]
	// Direct marker (own or inherited) wins.
	if (marker === true) return true
	if (marker !== undefined) return false
	// Provider wrappers forward the brand as an own or inherited boolean.
	return (value as { isTable?: unknown }).isTable === true
}
