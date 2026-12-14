// Raw BSON-preserving decoding and safe numeric terminal conversion.

import type { MongoCodec, MongoCodecs } from './provider-options'
import { lookupField, type MongoCollectionSchema } from './schema'

/** Decode one terminal (count/sum/avg/min/max) with safe numeric policy. */
export function decodeTerminal(value: unknown, fn: string): number {
	if (value === null || value === undefined) {
		if (fn === 'sum') return 0
		throw new Error(`Sequence contains no elements (${fn})`)
	}
	const n = toSafeNumber(value)
	if (n === null) {
		throw new Error(
			`MongoDB numeric aggregate '${fn}' cannot be safely represented as a JavaScript number (got ${describeBson(value)}).`
		)
	}
	return n
}
function toSafeNumber(value: unknown): number | null {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null
	if (typeof value === 'bigint') {
		return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
			? Number(value)
			: null
	}
	if (value !== null && typeof value === 'object') {
		const rec = value as Record<string, unknown>
		// mongodb driver Long: { low, high, unsigned } + toNumber().
		if (typeof (rec as { toNumber?: unknown }).toNumber === 'function') {
			try {
				const n = (rec as { toNumber: () => number }).toNumber()
				return typeof n === 'number' && Number.isSafeInteger(n) ? n : null
			} catch {
				return null
			}
		}
		// Decimal128: { bytes } + toString().
		if (typeof (rec as { toString?: unknown }).toString === 'function' && '_bsontype' in rec) {
			try {
				const s = String((rec as { toString: () => string }).toString())
				const n = Number(s)
				return Number.isFinite(n) ? n : null
			} catch {
				return null
			}
		}
	}
	return null
}
function describeBson(value: unknown): string {
	if (value !== null && typeof value === 'object') {
		const t = (value as { _bsontype?: unknown })._bsontype
		if (typeof t === 'string') return t
		if (value instanceof Date) return 'Date'
		return 'object'
	}
	return typeof value
}
/** Apply explicit optional result codecs post-read (never affects semantics). */
export function applyCodecs(
	row: Record<string, unknown>,
	codecs: MongoCodecs | undefined,
	schema: MongoCollectionSchema | undefined,
	collection: string
): Record<string, unknown> {
	if (!codecs) return row
	const out = { ...row }
	for (const [path, codec] of Object.entries(codecs)) {
		if (!(path in out)) continue
		const decl = lookupField(schema, path)
		void decl
		void collection
		out[path] = (codec as MongoCodec)(out[path])
	}
	return out
}
