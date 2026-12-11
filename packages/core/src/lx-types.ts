// lx-types is type-only over `./bindings` for the binding value types.
// Runtime snapshot helpers live in `./bindings` (parser-free entry); this
// file must not import it at runtime.
import type { CollectionElement, CollectionReceiverKind } from './bindings'
import { mapObject } from './utils'

/** A leaf literal in the expression IR (`number`, `string`, `boolean`, `null`). */
export type LxAtom = number | string | boolean | null
/** A nested object in the expression IR (select shapes, group projections). */
export type LxObject = { [key: string]: LxValue }
/** Any value node: a leaf literal or a nested object. */
export type LxValue = LxAtom | LxObject
/** Inferred type tag for a `number` IR value. */
export interface DbTypeNumber {
	kind: 'number'
}
/** Inferred type tag for a `string` IR value. */
export interface DbTypeString {
	kind: 'string'
}
/** Inferred type tag for a `boolean` IR value (predicates, string checks, `isNull`, …). */
export interface DbTypeBoolean {
	kind: 'boolean'
}
/** Inferred type tag for a `null` IR value (also the fallback for unknown columns). */
export interface DbTypeNull {
	kind: 'null'
}
/** Inferred type tag for an object IR value: property name → member type. */
export interface DbTypeObject {
	kind: 'object'
	properties: { [key: string]: DbType }
}
/*
export interface DbTypeTuple {
	kind: 'tuple'
	items: DbType[]
}
export interface DbTypeArray {
	kind: 'array'
	items: DbType
}
*/
export type DbType = DbTypeNumber | DbTypeString | DbTypeBoolean | DbTypeNull | DbTypeObject
/*| DbTypeTuple
	| DbTypeArray*/
export abstract class DbValue {
	abstract type: DbType
}

/** An object shape (`select` projection, join/group result): property name → `DbValue`. */
export class DbObject<Entry> extends DbValue {
	constructor(public readonly properties: AnalyzedObject<Entry>) {
		super()
	}
	get type(): DbType {
		return {
			kind: 'object',
			properties: mapObject(this.properties, (value) => value.type),
		}
	}
}

/** Thrown when `DbAtom` holds a non-`LxAtom` value or operand/result types mismatch. */
export class TypeMismatchError extends Error {
	constructor(actual: string, expected: string[]) {
		super(`Type mismatch: expected ${expected.join('|')}, got ${actual}`)
	}
}

/** A leaf literal value (`number`/`string`/`boolean`/`null`) in the expression IR. */
export class DbAtom<Entry extends LxAtom> extends DbValue {
	constructor(public readonly value: Entry) {
		super()
	}
	get type(): DbType {
		const type = this.value === null ? 'null' : typeof this.value
		if (['number', 'string', 'boolean', 'null'].includes(type)) {
			return {
				kind: type as 'number' | 'string' | 'boolean' | 'null',
			}
		}
		throw new TypeMismatchError(type, ['number', 'string', 'boolean', 'null'])
	}
}

/**
 * A bound collection snapshot in the expression IR: a validated array or Set
 * binding (`ids.includes(u.id)` / `ids.has(u.id)` receiver). Never a scalar
 * `DbAtom`: membership receivers keep their array/Set identity through scope
 * construction so composition can validate receiver, method, and arity.
 */
export class DbCollection extends DbValue {
	/** Detached membership values (snapshot copy, never the caller's collection). */
	readonly values: CollectionElement[]
	constructor(
		public readonly receiver: CollectionReceiverKind,
		values: readonly CollectionElement[]
	) {
		super()
		this.values = [...values] as CollectionElement[]
	}
	get type(): DbType {
		// Collections only appear as membership receivers; the membership
		// operation itself carries the boolean type. `null` marks the
		// non-scalar position (never a scalar type, never an object shape).
		return { kind: 'null' }
	}
	/** Fresh detached copy of the snapshot values (safe for evaluation/lowering). */
	snapshot(): CollectionElement[] {
		return [...this.values]
	}
}

/** A column reference: `u.age` compiles to `DbVariable('age')` (scoped: `__outer.age`). */
export class DbVariable extends DbValue {
	public readonly type: DbType
	constructor(
		public readonly name: string,
		variableMap: Record<string, DbValue>
	) {
		super()
		// TODO: wire a real type environment from the queryable schema so
		// column references carry their declared types. The parse entry points
		// only see raw lambdas (no schema), so unknown names fall back to
		// `null`: comparison/string operators ignore operand types, and
		// `??`/`?:` correctly propagate the fallback operand's type.
		this.type = variableMap[name]?.type ?? { kind: 'null' }
	}
}

/** Thrown when an operator's operand types are incompatible. */
export class OperandsMismatchError extends Error {
	constructor(expected: DbType[], actual: DbType[]) {
		super(`Operands mismatch: expected ${expected.join('|')}, got ${actual}`)
	}
}
/** An operator application: `DbOperator('>', [DbVariable('age'), DbAtom(21)])`. */
export class DbOperator<Op extends string> extends DbValue {
	public readonly operands: (DbValue | DbObject<any>)[] //Parameters<DbOperation[Op]>
	constructor(
		public readonly operator: Op,
		...operands: (DbValue | DbObject<any>)[] /*Parameters<DbOperation[Op]>*/
	) {
		super()
		this.operands = operands
	}
	get type(): DbType {
		/* TODO: validate
		const expectedTypes = this.getExpectedTypes()
		const actualTypes = this.operands.map((op) => op?.type ?? 'null')

		if (!this.areTypesCompatible(expectedTypes, actualTypes)) {
			throw new OperandsMismatchError(expectedTypes, actualTypes)
		}*/

		return this.getResultType()
	}
	private getResultType(): DbType {
		switch (this.operator) {
			case '=':
			case '!=':
			case '<':
			case '>':
			case '<=':
			case '>=':
			case '&&':
			case '||':
			case '!':
			case 'contains':
			case 'startsWith':
			case 'endsWith':
			case 'isEmpty':
			case 'isNullOrEmpty':
			case 'isNull':
			case 'like':
			case 'isNotNull':
			case 'includes':
				return {
					kind: 'boolean',
				}
			case '+':
			case '*':
			case '-':
			case '/':
			case '%': {
				const kinds = this.operands.map((op) => (op as DbValue)?.type?.kind)
				if (this.operator === '+' && kinds.includes('string')) {
					return { kind: 'string' }
				}
				return {
					kind: 'number',
				}
			}
			case 'indexOf':
			case 'length':
				return {
					kind: 'number',
				}
			case 'substring':
			case 'toLowerCase':
			case 'toUpperCase':
			case 'trim':
			case 'concat':
			case 'replace':
				return {
					kind: 'string',
				}
			case '??':
			case '?:':
				return (
					this.operands[1]?.type ?? {
						kind: 'null',
					}
				)
			default:
				return {
					kind: 'number',
				}
		}
	}
}
/** Property-wise IR for an object shape: each key of `Entry` maps to a `DbValue`. */
export type AnalyzedObject<Entry> = {
	[K in keyof Entry]: DbValue
}

/** Operator vocabularies for the expression IR (see `DbOperation` for implementations). */
export const lxOperators = {
	comparison: ['>', '<', '>=', '<=', '=', '!='] as const,
	arithmetic: ['+', '-', '*', '/', '%'] as const,
	string: ['toUpperCase', 'toLowerCase', 'startsWith', 'endsWith', 'contains'] as const,
	booleanString: ['startsWith', 'endsWith', 'contains'] as const,
}
/** Comparison operator names (`=`, `!=`, `<`, `>`, `<=`, `>=`). */
export type ComparisonOperator = (typeof lxOperators.comparison)[number]
/** Arithmetic operator names (`+`, `-`, `*`, `/`, `%`). */
export type ArithmeticOperator = (typeof lxOperators.arithmetic)[number]
/** String-transform operator names (`toUpperCase`, `startsWith`, …). */
export type StringOperator = (typeof lxOperators.string)[number]
/** String predicates usable as booleans (`startsWith`, `endsWith`, `contains`). */
export type BooleanStringOperator = (typeof lxOperators.booleanString)[number]

/**
 * Narrow a runtime operator string to a comparison operator.
 *
 * @param op - operator name, e.g. `'>'`
 * @returns `true` when `op` is one of `lxOperators.comparison`
 */
export function isComparisonOperator(op: string): op is ComparisonOperator {
	return lxOperators.comparison.includes(op as ComparisonOperator)
}

/**
 * Narrow a runtime operator string to an arithmetic operator.
 *
 * @param op - operator name, e.g. `'+'`
 * @returns `true` when `op` is one of `lxOperators.arithmetic`
 */
export function isArithmeticOperator(op: string): op is ArithmeticOperator {
	return lxOperators.arithmetic.includes(op as ArithmeticOperator)
}

/**
 * Narrow a runtime operator string to a string operator.
 *
 * @param op - operator name, e.g. `'startsWith'`
 * @returns `true` when `op` is one of `lxOperators.string`
 */
export function isStringOperator(op: string): op is StringOperator {
	return lxOperators.string.includes(op as StringOperator)
}

/**
 * Narrow a runtime operator string to a boolean string predicate.
 *
 * @param op - operator name, e.g. `'contains'`
 * @returns `true` when `op` is one of `lxOperators.booleanString`
 */
export function isBooleanStringOperator(op: string): op is BooleanStringOperator {
	return lxOperators.booleanString.includes(op as BooleanStringOperator)
}
