import type { IterableRoot, JoinKind, SyncQueryable } from './query'

/** Deferred pipeline op: structural subset shared by IDB/Sheets providers (see their `*Op` types). */
export type PipelineOp =
	| { kind: 'where'; run: (row: never) => boolean }
	| { kind: 'select'; run: (row: never) => unknown }
	| { kind: 'selectScalar'; run: (row: never) => unknown }
	| { kind: 'cast'; run: (row: never) => unknown }
	| { kind: 'ofType'; run: (row: never) => boolean }
	| { kind: 'order'; orders: { run: (row: never) => unknown; direction: 'asc' | 'desc' }[] }
	| { kind: 'skip'; n: number }
	| { kind: 'take'; n: number }
	| { kind: 'distinct' }
	| { kind: 'distinctBy'; run: (row: never) => unknown }
	| { kind: 'defaultIfEmpty'; dft?: unknown; hasDefault: boolean }
	| { kind: 'reverse' }
	| { kind: 'concat'; rows: () => Promise<unknown[]> }
	| {
			kind: 'set'
			op: 'union' | 'unionAll' | 'intersect' | 'except'
			rows: () => Promise<unknown[]>
	  }
	| {
			kind: 'setBy'
			op: 'union' | 'intersect' | 'except'
			rows: () => Promise<unknown[]>
			key: (row: never) => unknown
	  }
	| {
			kind: 'join'
			inner: () => Promise<unknown[]>
			outerKey: (row: never) => unknown
			innerKey: (row: unknown) => unknown
			result: (o: never, i: unknown) => unknown
			mode: JoinKind
	  }
	| {
			kind: 'groupJoin'
			inner: () => Promise<unknown[]>
			outerKey: (row: never) => unknown
			innerKey: (row: unknown) => unknown
			result: (o: never, g: SyncQueryable<unknown>) => unknown
	  }
	| {
			kind: 'groupBy'
			key: (row: never) => unknown
			result: (k: never, g: SyncQueryable<never>) => unknown
			having?: (key: never, group: SyncQueryable<never>) => boolean
	  }
	| {
			kind: 'aggregateBy'
			key: (row: never) => unknown
			seed: unknown
			func: (a: never, r: never) => unknown
	  }
	| { kind: 'countBy'; key: (row: never) => unknown }

export type PipelineHandler = (
	sync: SyncQueryable<unknown>,
	op: any,
	shouldApplyWhere?: (op: any) => boolean
) => Promise<SyncQueryable<unknown>> | SyncQueryable<unknown>

/** Shared `orderBy`/`thenBy` chain builder for deferred-pipeline providers (IDB, Sheets). */
export function applyPipelineOrders(
	sync: SyncQueryable<unknown>,
	orders: { run: (row: never) => unknown; direction: 'asc' | 'desc' }[]
): SyncQueryable<unknown> {
	const first = orders[0]
	let out =
		first.direction === 'asc'
			? sync.orderBy(first.run as (row: unknown) => unknown)
			: sync.orderByDescending(first.run as (row: unknown) => unknown)
	for (const o of orders.slice(1)) {
		const cur = out as unknown as {
			thenBy(s: (r: unknown) => unknown): SyncQueryable<unknown>
			thenByDescending(s: (r: unknown) => unknown): SyncQueryable<unknown>
		}
		out =
			o.direction === 'asc'
				? cur.thenBy(o.run as (row: unknown) => unknown)
				: cur.thenByDescending(o.run as (row: unknown) => unknown)
	}
	return out
}

const setHandlers: Record<
	'union' | 'unionAll' | 'intersect' | 'except',
	(sync: SyncQueryable<unknown>, rows: unknown[]) => SyncQueryable<unknown>
> = {
	union: (sync, rows) => sync.union(rows as IterableRoot<unknown>),
	unionAll: (sync, rows) => sync.concat(rows as IterableRoot<unknown>),
	intersect: (sync, rows) => sync.intersect(rows as IterableRoot<unknown>),
	except: (sync, rows) => sync.except(rows as IterableRoot<unknown>),
}

const setByHandlers: Record<
	'union' | 'intersect' | 'except',
	(
		sync: SyncQueryable<unknown>,
		rows: unknown[],
		key: (row: never) => unknown
	) => SyncQueryable<unknown>
> = {
	union: (sync, rows, key) =>
		sync.unionBy(rows as IterableRoot<unknown>, key as (row: unknown) => never),
	intersect: (sync, rows, key) =>
		sync.intersectBy(rows as IterableRoot<unknown>, key as (row: unknown) => never),
	except: (sync, rows, key) =>
		sync.exceptBy(rows as IterableRoot<unknown>, key as (row: unknown) => never),
}

/**
 * Shared deferred-pipeline interpreter for IDB/Sheets providers: replays ops
 * over an in-memory `SyncQueryable`. One table instead of a copy per
 * provider; the only per-provider variance is `shouldApplyWhere` (IDB skips
 * leading wheres already applied as store residuals).
 */
export const pipelineHandlers: Record<PipelineOp['kind'], PipelineHandler> = {
	where: (sync, op, shouldApplyWhere) =>
		!shouldApplyWhere || shouldApplyWhere(op)
			? (sync.where(op.run as (r: unknown) => boolean) as SyncQueryable<unknown>)
			: sync,
	select: (sync, op) => sync.select(op.run as (r: unknown) => unknown),
	selectScalar: (sync, op) => sync.select(op.run as (r: unknown) => unknown),
	cast: (sync, op) => sync.select(op.run as (r: unknown) => unknown),
	ofType: (sync, op) =>
		sync.where(op.run as (r: unknown) => boolean) as unknown as SyncQueryable<unknown>,
	order: (sync, op) => applyPipelineOrders(sync, op.orders),
	skip: (sync, op) => sync.skip(op.n),
	take: (sync, op) => sync.take(op.n),
	distinct: (sync) => sync.distinct(),
	distinctBy: (sync, op) => sync.distinctBy(op.run as (r: unknown) => unknown),
	defaultIfEmpty: (sync, op) => sync.defaultIfEmpty(op.dft as never),
	reverse: (sync) => sync.reverse(),
	concat: async (sync, op) => sync.concat((await op.rows()) as IterableRoot<unknown>),
	set: async (sync, op) =>
		(
			setHandlers as Record<
				string,
				(s: SyncQueryable<unknown>, r: unknown[]) => SyncQueryable<unknown>
			>
		)[op.op as string](sync, await op.rows()),
	setBy: async (sync, op) =>
		(
			setByHandlers as Record<
				string,
				(
					s: SyncQueryable<unknown>,
					r: unknown[],
					k: (row: never) => unknown
				) => SyncQueryable<unknown>
			>
		)[op.op as string](sync, await op.rows(), op.key),
	join: async (sync, op) =>
		sync.join(
			(await op.inner()) as IterableRoot<unknown>,
			op.outerKey as (r: unknown) => never,
			op.innerKey as (r: unknown) => unknown,
			op.result as (o: unknown, i: unknown) => never,
			op.mode
		) as SyncQueryable<unknown>,
	groupJoin: async (sync, op) =>
		sync.groupJoin(
			(await op.inner()) as IterableRoot<unknown>,
			op.outerKey as (r: unknown) => never,
			op.innerKey as (r: unknown) => unknown,
			op.result as (o: unknown, g: SyncQueryable<unknown>) => never
		) as SyncQueryable<unknown>,
	groupBy: (sync, op) =>
		(
			sync as unknown as {
				groupBy(
					k: (r: unknown) => unknown,
					r: (k: unknown, g: SyncQueryable<unknown>) => unknown,
					h?: (k: unknown, g: SyncQueryable<unknown>) => boolean
				): SyncQueryable<unknown>
			}
		).groupBy(
			op.key as (r: unknown) => unknown,
			op.result as (k: unknown, g: SyncQueryable<unknown>) => unknown,
			op.having as ((k: unknown, g: SyncQueryable<unknown>) => boolean) | undefined
		),
	aggregateBy: (sync, op) =>
		(
			sync as unknown as {
				aggregateBy(
					k: (r: unknown) => unknown,
					s: unknown,
					f: (a: unknown, r: unknown) => unknown
				): SyncQueryable<unknown>
			}
		).aggregateBy(
			op.key as (r: unknown) => unknown,
			op.seed as unknown,
			op.func as (a: unknown, r: unknown) => unknown
		),
	countBy: (sync, op) =>
		sync.countBy(op.key as (r: unknown) => never) as unknown as SyncQueryable<unknown>,
}
