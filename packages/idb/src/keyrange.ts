import {
	DbAtom,
	DbCollection,
	DbOperator,
	type DbValue,
	DbVariable,
	stableKey,
} from '@linq.ts/core/provide'
import { idbKeyRange } from './idb'

/** Count every `&&`-flattened leaf across the composed where predicates. */
export function countLeaves(predicates: DbValue[]): number {
	let n = 0
	const walk = (node: DbValue): void => {
		if (node instanceof DbOperator && node.operator === '&&') {
			for (const op of node.operands) walk(op as DbValue)
			return
		}
		n++
	}
	for (const p of predicates) walk(p)
	return n
}

export function fieldValue(row: unknown, field: string): unknown {
	if (row === null || typeof row !== 'object') return row
	const rec = row as Record<string, unknown>
	// Literal match wins: partial predicates treat dotted names as single
	// top-level keys (`{ 'a.b': 1 }` matches `row['a.b']`, not `row.a.b`).
	// Fall back to nested descent so existing function predicates (`u.a.b`)
	// keep their behavior.
	if (Object.hasOwn(rec, field)) return rec[field]
	let cur: unknown = row
	for (const p of field.split('.')) {
		if (cur === null || typeof cur !== 'object') return undefined
		cur = (cur as Record<string, unknown>)[p]
	}
	return cur
}
export function compareValues(a: unknown, b: unknown): number {
	if (a === b) return 0
	if (a === null || a === undefined) return -1
	if (b === null || b === undefined) return 1
	if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : 1
	if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0
	const sa = stableKey(a)
	const sb = stableKey(b)
	return sa < sb ? -1 : sa > sb ? 1 : 0
}
export type DbLeaf = { field: string; op: '=' | '!=' | '<' | '>' | '<=' | '>='; value: unknown }
function flatten(node: DbValue, out: DbValue[]): void {
	if (node instanceof DbOperator && node.operator === '&&') {
		for (const op of node.operands) flatten(op as DbValue, out)
		return
	}
	out.push(node)
}
function leafOf(node: DbValue): DbLeaf | null {
	if (!(node instanceof DbOperator)) return null
	// Partial predicates lower `null` values to `isNull(column)`: eligible for
	// key-range extraction only when targeting the keyPath (IndexedDB can
	// `only(null)` on the primary key; indexes over nullable fields rely on
	// residual filtering instead — see plan eligibility below).
	if (node.operator === 'isNull' || node.operator === 'isNotNull') {
		if (node.operands.length !== 1) return null
		const target = node.operands[0] as DbValue
		const field = target instanceof DbVariable && !target.name.startsWith('__') ? target.name : null
		if (field === null) return null
		// Only equality-null on a usable field can drive a key range.
		return node.operator === 'isNull' ? { field, op: '=', value: null } : null
	}
	if (!['=', '!=', '<', '>', '<=', '>='].includes(node.operator)) return null
	if (node.operands.length !== 2) return null
	const [l, r] = node.operands as DbValue[]
	const col = (v: DbValue): string | null =>
		v instanceof DbVariable && !v.name.startsWith('__') ? v.name : null
	const atom = (v: DbValue): { ok: boolean; value: unknown } =>
		v instanceof DbAtom ? { ok: true, value: v.value } : { ok: false, value: undefined }
	// Membership over a bound collection never drives a key range: the value
	// list is not a single equality bound. Return null so extraction falls
	// back to full scan + residual `evalDbValue` filtering (parity path).
	if (node instanceof DbOperator && node.operator === 'includes') return null
	if (node instanceof DbCollection) return null
	if (!(node instanceof DbOperator)) return null
	const lc = col(l)
	const rc = col(r)
	const la = atom(l)
	const ra = atom(r)
	const flip = (op: DbLeaf['op']): DbLeaf['op'] =>
		op === '<' ? '>' : op === '>' ? '<' : op === '<=' ? '>=' : op === '>=' ? '<=' : op
	if (lc !== null && ra.ok) return { field: lc, op: node.operator as DbLeaf['op'], value: ra.value }
	if (rc !== null && la.ok)
		return { field: rc, op: flip(node.operator as DbLeaf['op']), value: la.value }
	return null
}
export interface KeyRangePlan {
	field: string
	indexName: string | null
	lower: unknown
	upper: unknown
	lowerOpen: boolean
	upperOpen: boolean
	equalityOnly: boolean
	consumed: DbLeaf[]
	remaining: DbLeaf[]
}
export function extractKeyRange(
	predicates: DbValue[],
	keyPath: string | null,
	indexFields: Map<string, string>
): KeyRangePlan | null {
	if (predicates.length === 0) return null
	const leaves: DbValue[] = []
	for (const p of predicates) flatten(p, leaves)
	const parsed = leaves.map(leafOf)
	if (parsed.some((l) => l === null)) return null
	const items = parsed as DbLeaf[]
	const byField = new Map<string, DbLeaf[]>()
	for (const leaf of items) {
		const g = byField.get(leaf.field) ?? []
		g.push(leaf)
		byField.set(leaf.field, g)
	}
	const indexed = new Set(indexFields.values())
	const candidates = [...byField.entries()].filter(
		([f]) => (keyPath !== null && f === keyPath) || indexed.has(f)
	)
	if (candidates.length === 0) return null
	candidates.sort(([fa, la], [fb, lb]) => {
		const ak = keyPath !== null && fa === keyPath ? 0 : 1
		const bk = keyPath !== null && fb === keyPath ? 0 : 1
		if (ak !== bk) return ak - bk
		return lb.length - la.length
	})
	const [field, group] = candidates[0] as [string, DbLeaf[]]
	const eq = group.filter((l) => l.op === '=')
	const eqFirst = eq[0]
	let lower: unknown
	let upper: unknown
	let lowerOpen = false
	let upperOpen = false
	let hasLower = eqFirst !== undefined
	let hasUpper = eqFirst !== undefined
	if (eqFirst) {
		lower = eqFirst.value
		upper = eqFirst.value
	}
	const remaining: DbLeaf[] = []
	const consumed: DbLeaf[] = []
	for (const leaf of group) {
		if (eqFirst !== undefined) {
			if (leaf.op === '=') consumed.push(leaf)
			else remaining.push(leaf)
			continue
		}
		switch (leaf.op) {
			case '>':
				if (
					!hasLower ||
					compareValues(leaf.value, lower) > 0 ||
					(compareValues(leaf.value, lower) === 0 && !lowerOpen)
				) {
					lower = leaf.value
					lowerOpen = true
					hasLower = true
				}
				consumed.push(leaf)
				break
			case '>=':
				if (!hasLower || compareValues(leaf.value, lower) > 0) {
					lower = leaf.value
					lowerOpen = false
					hasLower = true
				}
				consumed.push(leaf)
				break
			case '<':
				if (
					!hasUpper ||
					compareValues(leaf.value, upper) < 0 ||
					(compareValues(leaf.value, upper) === 0 && !upperOpen)
				) {
					upper = leaf.value
					upperOpen = true
					hasUpper = true
				}
				consumed.push(leaf)
				break
			case '<=':
				if (!hasUpper || compareValues(leaf.value, upper) < 0) {
					upper = leaf.value
					upperOpen = false
					hasUpper = true
				}
				consumed.push(leaf)
				break
			default:
				remaining.push(leaf)
				break
		}
	}
	if (!hasLower && !hasUpper) return null
	let indexName: string | null = null
	if (!(keyPath !== null && field === keyPath)) {
		for (const [n, f] of indexFields)
			if (f === field) {
				indexName = n
				break
			}
	}
	return {
		field,
		indexName,
		lower,
		upper,
		lowerOpen,
		upperOpen,
		equalityOnly: eqFirst !== undefined && remaining.length === 0,
		consumed,
		remaining,
	}
}
export function buildIDBKeyRange(plan: KeyRangePlan): unknown {
	const kr = idbKeyRange()
	if (plan.equalityOnly && plan.lower !== undefined) return kr.only(plan.lower)
	const hl = plan.lower !== undefined
	const hu = plan.upper !== undefined
	if (hl && hu) return kr.bound(plan.lower, plan.upper, plan.lowerOpen, plan.upperOpen)
	if (hl) return kr.lowerBound(plan.lower, plan.lowerOpen)
	return kr.upperBound(plan.upper, plan.upperOpen)
}
export function describePlan(plan: KeyRangePlan): string {
	if (plan.equalityOnly) return `only(${stableKey(plan.lower)})`
	const parts: string[] = []
	if (plan.lower !== undefined)
		parts.push(`lower=${stableKey(plan.lower)}${plan.lowerOpen ? ' (open)' : ''}`)
	if (plan.upper !== undefined)
		parts.push(`upper=${stableKey(plan.upper)}${plan.upperOpen ? ' (open)' : ''}`)
	return `bound(${parts.join(', ')})`
}
