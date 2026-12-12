/** Minimal TS host types (duck-typed, no typescript import). */
export interface TsTypeLike {
	flags?: number
	target?: unknown
	objectFlags?: number
}
export interface TsSymbolLike {
	name: string
	declarations?: readonly unknown[] | undefined
	members?: unknown
	/** TS-internal union constituents for duck-typed union narrowing. */
	types?: readonly TsTypeLike[] | undefined
}
export interface TsCheckerLike {
	getTypeAtLocation?(node: unknown): TsTypeLike
	getApparentType?(t: TsTypeLike): TsTypeLike
	isArrayType?(t: TsTypeLike): boolean
	isUnionType?(t: TsTypeLike): boolean
	getElementTypeOfArrayType?(t: TsTypeLike): TsTypeLike | undefined
	getTypeArguments?(t: TsTypeLike): readonly TsTypeLike[]
	getUnionTypeParts?(t: TsTypeLike): readonly TsTypeLike[]
	getPropertiesOfType?(t: TsTypeLike): readonly TsSymbolLike[]
	getPropertyOfType?(t: TsTypeLike, name: string): TsSymbolLike | undefined
	getTypeOfSymbol?(s: TsSymbolLike): TsTypeLike
	getTypeOfSymbolAtLocation?(s: TsSymbolLike, node: unknown): TsTypeLike
	typeToString?(t: TsTypeLike): string
	getAliasedSymbol?(s: TsSymbolLike): TsSymbolLike | undefined
}
export interface TsSourceFileLike {
	fileName?: string
}
export interface TsProgramLike {
	getSourceFile?(fileName: string): TsSourceFileLike | undefined
	getTypeChecker?(): TsCheckerLike | undefined
}
export interface AstNodeLike {
	getStart?(): number
	getEnd?(): number
	forEachChild?(cb: (n: AstNodeLike) => void): void
}
