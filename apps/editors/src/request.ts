/**
 * One request context + lazy member resolution (optimise-lq-langserv 2.2/2.3).
 *
 * Capture source text/snapshot, resolved tag, and the current host program
 * once per LQ request. Reuse its source file/checker; never create a second
 * program or language service. Cache member names/symbols separately from
 * display types: completion enumerates names without rendering every type.
 *
 * Ownership: the context owns per-request memoization only. Cross-request
 * reuse lives in `cache.ts` (syntax LRU + program-scoped semantic map).
 * Request contexts never retain the program beyond the request.
 */
import { countPhase } from './cache'
import type { TsTypeCheckerLike as TsCheckerLike, TsProgramLike, TsSourceFileLike } from './index'

export interface LazyMember {
	typeString(): string
	symbol(): unknown
}
export interface LazyMemberMap {
	names(): readonly string[]
	has(name: string): boolean
	get(name: string): LazyMember | undefined
}
class LazyMap implements LazyMemberMap {
	private order: string[]
	private render: Map<string, () => string>
	private symbols: Map<string, unknown>
	constructor(names: string[], render: Map<string, () => string>, symbols: Map<string, unknown>) {
		this.order = names
		this.render = render
		this.symbols = symbols
	}
	names(): readonly string[] {
		return this.order
	}
	has(name: string): boolean {
		return this.render.has(name)
	}
	get(name: string): LazyMember | undefined {
		const r = this.render.get(name)
		if (!r) return undefined
		const s = this.symbols.get(name)
		return {
			typeString: () => {
				countPhase('memberRender')
				return r()
			},
			symbol: () => s,
		}
	}
}
/** One LQ request: source, tag, program, file, checker captured once. */
export class LqRequestContext {
	readonly source: string
	readonly tag: string
	readonly fileName: string
	readonly program: TsProgramLike | undefined
	readonly sourceFile: TsSourceFileLike | undefined
	readonly checker: TsCheckerLike | undefined
	private memberCache = new Map<number, LazyMemberMap | null>()
	private nodeCache = new Map<string, unknown>()
	constructor(source: string, tag: string, fileName: string, program: TsProgramLike | undefined) {
		this.source = source
		this.tag = tag
		this.fileName = fileName
		this.program = program
		let sf: TsSourceFileLike | undefined
		let checker: TsCheckerLike | undefined
		try {
			sf = program?.getSourceFile?.(fileName) as TsSourceFileLike | undefined
			checker = program?.getTypeChecker?.() as TsCheckerLike | undefined
		} catch {
			sf = undefined
			checker = undefined
		}
		this.sourceFile = sf
		this.checker = checker
	}
	cachedNode(key: string): unknown | undefined {
		return this.nodeCache.get(key)
	}
	storeNode(key: string, node: unknown): void {
		this.nodeCache.set(key, node)
	}
	cachedMembers(index: number): LazyMemberMap | null | undefined {
		return this.memberCache.get(index)
	}
	storeMembers(index: number, m: LazyMemberMap | null): void {
		this.memberCache.set(index, m)
	}
}
/** Build a lazy (name/symbol-first) member map from a checker property list. */
export function lazyMembersFromProps(
	props: readonly { name: string; render: () => string; symbol?: unknown }[]
): LazyMemberMap {
	const order = props.map((p) => p.name)
	const render = new Map(props.map((p) => [p.name, p.render] as [string, () => string]))
	const symbols = new Map(props.map((p) => [p.name, p.symbol] as [string, unknown]))
	return new LazyMap(order, render, symbols)
}
