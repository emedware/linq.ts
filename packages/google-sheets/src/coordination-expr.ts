// Server-side evaluation of validated CoordExpr nodes against fresh decoded
// rows. Function source is never evaluated as code: only the allowlisted
// operator set is interpreted, and anything else rejects before mutation.

import type { CoordExpr } from './coordination'
import { SheetsCoordinationError } from './coordination'

function unsupported(message: string): SheetsCoordinationError {
	return new SheetsCoordinationError('unsupported', message, { operation: 'evaluateCoordExpr' })
}

function stableKey(v: unknown): string {
	return JSON.stringify(v ?? null)
}

function compareValues(a: unknown, b: unknown): number {
	if (a === b) return 0
	if (a == null) return -1
	if (b == null) return 1
	if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : 1
	if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0
	if (typeof a === 'boolean' && typeof b === 'boolean') return a === b ? 0 : a ? 1 : -1
	return String(a) < String(b) ? -1 : 1
}

const impls: Record<string, (vals: unknown[]) => unknown> = {
	'=': (vals) => vals.every((v, i) => i === 0 || stableKey(v) === stableKey(vals[0])),
	'!=': (vals) => stableKey(vals[0]) !== stableKey(vals[1]),
	'<': (vals) => compareValues(vals[0], vals[1]) < 0,
	'>': (vals) => compareValues(vals[0], vals[1]) > 0,
	'<=': (vals) => compareValues(vals[0], vals[1]) <= 0,
	'>=': (vals) => compareValues(vals[0], vals[1]) >= 0,
	'&&': (vals) => vals.every((v) => !!v),
	'||': (vals) => vals.some((v) => !!v),
	'!': (vals) => !vals[0],
	'+': (vals) =>
		typeof vals[0] === 'string' || typeof vals[1] === 'string'
			? String(vals[0]) + String(vals[1])
			: (vals[0] as number) + (vals[1] as number),
	'-': (vals) => (vals[0] as number) - (vals[1] as number),
	'*': (vals) => (vals[0] as number) * (vals[1] as number),
	'/': (vals) => (vals[0] as number) / (vals[1] as number),
	'%': (vals) => (vals[0] as number) % (vals[1] as number),
	'??': (vals) => vals[0] ?? vals[1],
	'?:': (vals) => (vals[0] ? vals[1] : vals[2]),
	isNull: (vals) => vals[0] == null,
	isNotNull: (vals) => vals[0] != null,
	contains: (vals) => String(vals[0]).includes(String(vals[1])),
	startsWith: (vals) => String(vals[0]).startsWith(String(vals[1])),
	endsWith: (vals) => String(vals[0]).endsWith(String(vals[1])),
	toUpperCase: (vals) => String(vals[0]).toUpperCase(),
	toLowerCase: (vals) => String(vals[0]).toLowerCase(),
	trim: (vals) => String(vals[0]).trim(),
	length: (vals) => String(vals[0]).length,
	substring: (vals) =>
		vals[2] === undefined
			? String(vals[0]).substring(vals[1] as number)
			: String(vals[0]).substring(vals[1] as number, (vals[1] as number) + (vals[2] as number)),
	indexOf: (vals) => String(vals[0]).indexOf(String(vals[1])),
	replace: (vals) => String(vals[0]).replace(String(vals[1]), String(vals[2])),
	concat: (vals) => vals.map((v) => String(v)).join(''),
	floor: (vals) => Math.floor(vals[0] as number),
	ceil: (vals) => Math.ceil(vals[0] as number),
	round: (vals) => Math.round(vals[0] as number),
	abs: (vals) => Math.abs(vals[0] as number),
	isEmpty: (vals) => String(vals[0]).length === 0,
	isNullOrEmpty: (vals) => {
		const v = vals[0]
		return v == null || String(v).length === 0
	},
	like: (vals) => {
		const p = String(vals[1]).replace(/%/g, '.*').replace(/_/g, '.')
		return new RegExp(`^${p}$`).test(String(vals[0]))
	},
	includes: (vals) => {
		if (!Array.isArray(vals[0]))
			throw unsupported("Operator 'includes' requires a collection receiver.")
		if (vals.length !== 2) throw unsupported("Operator 'includes' requires exactly 2 operands.")
		return (vals[0] as unknown[]).some((v) => stableKey(v) === stableKey(vals[1]))
	},
}

/** Evaluate one validated expression node against one decoded row. */
export function evaluateCoordExpr(expr: CoordExpr, row: Record<string, unknown>): unknown {
	switch (expr.kind) {
		case 'atom':
			return expr.value
		case 'variable':
			return row[expr.name] ?? null
		case 'collection':
			return [...expr.values]
		case 'object': {
			const out: Record<string, unknown> = {}
			for (const [k, v] of Object.entries(expr.properties)) out[k] = evaluateCoordExpr(v, row)
			return out
		}
		case 'operator': {
			const impl = impls[expr.operator]
			if (!impl) throw unsupported(`Unsupported coordinated operator '${expr.operator}'.`)
			// Short-circuit && / || semantics stay predictable for null rows.
			return impl(expr.operands.map((o) => evaluateCoordExpr(o, row)))
		}
		default:
			throw unsupported('Unsupported coordinated expression node.')
	}
}

/** Evaluate a match expression as a boolean predicate over one row. */
export function evaluateCoordMatchExpr(expr: CoordExpr, row: Record<string, unknown>): boolean {
	const v = evaluateCoordExpr(expr, row)
	if (typeof v !== 'boolean')
		throw unsupported('Coordinated match expression must evaluate to a boolean.')
	return v
}

/** Evaluate a patch expression to a plain patch object for one row. */
export function evaluateCoordPatchExpr(
	expr: CoordExpr,
	row: Record<string, unknown>
): Record<string, unknown> {
	const v = evaluateCoordExpr(expr, row)
	if (v === null || typeof v !== 'object' || Array.isArray(v))
		throw unsupported('Coordinated patch expression must evaluate to an object.')
	const out: Record<string, unknown> = {}
	for (const [k, val] of Object.entries(v as Record<string, unknown>))
		if (val !== undefined) out[k] = val
	return out
}
