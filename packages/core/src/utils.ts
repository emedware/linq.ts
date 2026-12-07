/**
 * Map each property of an object through `mapper`, preserving keys.
 *
 * @param obj - source record
 * @param mapper - per-entry transform `(value, key) => result`
 * @returns new record with the same keys and mapped values
 * @example
 * ```ts
 * mapObject({ a: 1 }, (v) => v * 2) // { a: 2 }
 * ```
 */
export function mapObject<K extends PropertyKey, T, R>(
	obj: Record<K, T>,
	mapper: (value: T, key: K) => R
): Record<K, R> {
	return Object.fromEntries(
		(Object.entries(obj) as [K, T][]).map(([key, value]) => [key, mapper(value, key)])
	) as Record<K, R>
}
