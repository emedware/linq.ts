import {
	DbAtom,
	DbCollection,
	DbObject,
	DbOperator,
	type DbValue,
	DbVariable,
	evalIncludesMembership,
	stableKey,
} from '@linq.ts/core/provide'
import { compareValues, fieldValue } from './keyrange'

const dbOperatorImpls: Record<string, (vals: unknown[]) => unknown> = {
	'=': (vals) => vals.every((v, i) => i === 0 || stableKey(v) === stableKey(vals[0])),
	'!=': (vals) => stableKey(vals[0]) !== stableKey(vals[1]),
	'<': (vals) => compareValues(vals[0], vals[1]) < 0,
	'>': (vals) => compareValues(vals[0], vals[1]) > 0,
	'<=': (vals) => compareValues(vals[0], vals[1]) <= 0,
	'>=': (vals) => compareValues(vals[0], vals[1]) >= 0,
	'&&': (vals) => vals.every((v) => v),
	'||': (vals) => vals.some((v) => v),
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
		if (!Array.isArray(vals[0])) {
			throw new Error(`Unsupported expression for IndexedDB: 'includes'`)
		}
		if (vals.length !== 2) {
			throw new Error(`Operator 'includes' requires exactly 2 operands`)
		}
		return evalIncludesMembership(vals[0] as unknown[], vals[1])
	},
}

export function evalDbValue(node: DbValue | DbObject<unknown>, row: unknown): unknown {
	if (node instanceof DbVariable) {
		if (node.name.startsWith('__outer.')) return fieldValue(row, node.name.slice(8))
		if (node.name.startsWith('__inner.')) return fieldValue(row, node.name.slice(8))
		if (node.name.startsWith('__'))
			throw new Error(`Unsupported scoped column '${node.name}' outside a join`)
		return fieldValue(row, node.name)
	}
	if (node instanceof DbAtom) return node.value
	if (node instanceof DbCollection) return node.snapshot()
	if (node instanceof DbObject) {
		const out: Record<string, unknown> = {}
		for (const [k, v] of Object.entries(node.properties)) out[k] = evalDbValue(v as DbValue, row)
		return out
	}
	if (node instanceof DbOperator) {
		const ops = node.operands as DbValue[]
		const vals = ops.map((o) => evalDbValue(o, row))
		const impl = dbOperatorImpls[node.operator]
		if (!impl) throw new Error(`Unsupported expression for IndexedDB: '${node.operator}'`)
		return impl(vals)
	}
	throw new Error('Unsupported predicate structure for IndexedDB')
}
export function evalPredicate(parsed: DbValue, row: unknown): boolean {
	return evalDbValue(parsed, row) as boolean
}
