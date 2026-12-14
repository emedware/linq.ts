// Immutable ordered pipeline nodes: the unit of deferred composition.
import type { DbObject, DbValue } from '@linq.ts/core/provide'

export type JoinMode = 'inner' | 'left'
export interface OrderSpec {
	selector: DbValue
	direction: 'asc' | 'desc'
}
export type PipelineOp =
	| { kind: 'where'; parsed: DbValue }
	| { kind: 'select'; parsed: DbObject<unknown> }
	| { kind: 'selectScalar'; parsed: DbValue }
	| { kind: 'order'; orders: OrderSpec[] }
	| { kind: 'skip'; n: number }
	| { kind: 'take'; n: number }
	| {
			kind: 'join'
			inner: () => unknown
			outerKey: DbValue
			innerKey: DbValue
			result: DbObject<unknown>
			mode: JoinMode
	  }
	| { kind: 'groupBy'; key: DbValue; result: DbObject<unknown>; having?: DbValue }

export function isJoinOp(op: PipelineOp): boolean {
	return op.kind === 'join'
}
export function isGroupOp(op: PipelineOp): boolean {
	return op.kind === 'groupBy'
}
