// Evaluated-field normalization and server-side scalar type guards.
//
// Missing declared fields normalize to null (`$ifNull`) so missing and
// explicit null share query value; raw documents keep their original shape.
// Before filtering/ordering on evaluated fields, server-side guards reject
// incompatible array or object values with a contextual type error instead
// of letting MongoDB implicit array matching silently change semantics.

import { condOp } from './expr'
import { lookupField, type MongoCollectionSchema } from './schema'

/** Spreadable then/else branches without a literal `then:` key (biome `noThenProperty`). */
function condBranches(thenBranch: unknown, elseBranch: unknown): Record<string, unknown> {
	const c = condOp(null, thenBranch, elseBranch) as { $cond: Record<string, unknown> }
	const { if: _drop, ...rest } = c.$cond
	void _drop
	return rest
}

/** `$ifNull` normalization path for a declared field. */
export function normalizedPath(path: string): string {
	return `__n_${path.replace(/[^A-Za-z0-9_]/g, '_')}`
}
/** `$ifNull: ["$path", null]` for every participating declared field. */
export function normalizationStage(paths: string[]): Record<string, unknown> {
	const set: Record<string, unknown> = {}
	for (const p of paths) set[normalizedPath(p)] = { $ifNull: [`$${p}`, null] }
	return { $addFields: set }
}
function guardCondition(path: string, kind: 'number' | 'string' | 'boolean'): unknown {
	const val = `$${path}`
	const typeNames: Record<string, string[]> = {
		number: ['int', 'long', 'double', 'decimal'],
		string: ['string'],
		boolean: ['bool'],
	}
	const valid: unknown = {
		$or: [{ $eq: [{ $ifNull: [val, null] }, null] }, { $in: [{ $type: val }, typeNames[kind]] }],
	}
	// Per-document failure without optimizer constant-folding: the else branch
	// divides the INPUT field by zero, which errors for every incompatible
	// shape — numbers hit divide-by-zero, while arrays, objects, strings,
	// booleans and dates fail `$divide`'s numeric type check. `$sqrt`-style
	// probes are insufficient: they succeed on positive numbers in string or
	// boolean positions. Valid documents take the `then` branch and never
	// evaluate the division; invalid documents error with a server-side type
	// failure that wrapGuardError annotates with collection/path context.
	return { $cond: { if: valid, ...condBranches(1, { $divide: [val, 0] }) } }
}
/** Guard stage: one marker field per participating path; errors name path. */
export function guardStage(
	paths: string[],
	schema: MongoCollectionSchema | undefined,
	collection: string
): Record<string, unknown> | null {
	const set: Record<string, unknown> = {}
	for (const p of paths) {
		const decl = lookupField(schema, p)
		if (!decl) {
			throw new Error(
				`MongoDB field '${p}' is not declared in the scalar schema for collection '${collection}': declare it to evaluate it.`
			)
		}
		set[`__g_${p.replace(/[^A-Za-z0-9_]/g, '_')}`] = guardCondition(p, decl.kind)
	}
	if (Object.keys(set).length === 0) return null
	return { $addFields: set }
}
/** Wrap a driver error with collection/path context for guard failures. */
export function wrapGuardError(err: unknown, collection: string, paths: string[]): Error {
	const msg = err instanceof Error ? err.message : String(err)
	if (
		/only supports numeric|ConversionFailure|Failed to parse|cannot be converted|cannot be coerced|can't \$divide|divide by zero|\$sqrt|\$strLenCP|\$log|U_STRING_NOT_TERMINATED|String expected/i.test(
			msg
		)
	) {
		return new Error(
			`MongoDB scalar validation failed on collection '${collection}' (fields: ${paths.join(', ') || 'none'}): a scanned document holds an incompatible array or object value where a scalar was declared. ${msg}`
		)
	}
	return err instanceof Error ? err : new Error(String(err))
}
