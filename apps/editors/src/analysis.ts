/**
 * Browser-compatible analysis entry (`@linq.ts/lq-editors/analysis`).
 *
 * Host-neutral clause-local scopes, structured types, diagnostics,
 * completion, and hover over plain query bodies. No VSCode, Node, TS Server,
 * or TypeScript compiler imports. Acorn is the only runtime dependency
 * (already a dependency of the editors package and the lq package).
 */

export type { StructuredDiagnostic } from './analysis/diagnostics'
export { structuredDiagnostics } from './analysis/diagnostics'
export type { ScopeGraphBindingView } from './analysis/enrich'
export { bindingAtOffset, enrichScopeGraph, scopeGraphBindings } from './analysis/enrich'
export type {
	AnalysisCompletion,
	AnalysisDiagnostic,
	AnalysisHover,
	LqAnalysis,
} from './analysis/index'
export { analyzeQuery } from './analysis/index'
export type { InferCtx } from './analysis/inference'
export { inferExprType } from './analysis/inference'
export type { SchemaNode } from './analysis/schema'
export { schemaElementResolver, typeFromSchema } from './analysis/schema'
export type { ClauseScope, ScopeBinding, ScopeGraph, TypeResolver } from './analysis/scopes'
export {
	buildScopeGraph,
	scopeAfter,
	scopeBefore,
} from './analysis/scopes'
export type { TsAdapter } from './analysis/tsAdapter'
export { createTsAdapter } from './analysis/tsAdapter'
export type { LqPropertyDecl, LqTypeHandle, LqTypeKind, LqTypeSnapshot } from './analysis/types'
export {
	collectionType,
	displayWithNullability,
	groupingType,
	literalType,
	nullableType,
	objectTypeHandles,
	resolvePath,
	scalarType,
	unionSharedMembers,
	unionType,
	unknownType,
} from './analysis/types'
