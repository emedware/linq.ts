/**
 * Expression operator implementations shared by the in-memory runtime and the
 * documented Knex lowering (`engine.ts` maps each key to SQL). Keys are the IR
 * operator names (`DbOperator.operator`): comparison (`=`, `!=`, `<`, …),
 * boolean (`&&`, `||`, `!`), arithmetic, string, math, and null/conditional
 * (`??`, `?:`, `isNull`, `like`, …).
 *
 * Shared `includes` membership evaluation lives alongside (`DbOperator('includes',
 * DbCollection, needle)`): null matches only an explicit null element, other
 * values use `SameValueZero` (`Array.prototype.includes`) semantics.
 *
 * @example
 * ```ts
 * DbOperation['startsWith']('Alice', 'Al') // true
 * DbOperation['+'](1, 2)                   // 3
 * ```
 */
export function evalIncludesMembership(values: readonly unknown[], needle: unknown): boolean {
	if (needle === null) return (values as unknown[]).includes(null)
	if (needle === undefined) {
		throw new Error('Collection membership takes a scalar value expression; got undefined.')
	}
	if (needle !== null && typeof needle === 'object') {
		throw new Error(
			'Collection membership takes a scalar value expression; nested collections and object shapes are not supported.'
		)
	}
	return (values as unknown[]).includes(needle)
}
export const DbOperation = {
	'='<Entry extends number | string | boolean>(...ops: Entry[]): boolean {
		return ops.every((op, i) => i === 0 || op === ops[0])
	},
	'!='<Entry extends number | string | boolean>(op1: Entry, op2: Entry): boolean {
		return op1 !== op2
	},
	'<'<Entry extends number | string | boolean>(...ops: Entry[]): boolean {
		return ops.every((op, i) => i === 0 || op < ops[i - 1])
	},
	'>'<Entry extends number | string | boolean>(...ops: Entry[]): boolean {
		return ops.every((op, i) => i === 0 || op > ops[i - 1])
	},
	'<='<Entry extends number | string | boolean>(...ops: Entry[]): boolean {
		return ops.every((op, i) => i === 0 || op <= ops[i - 1])
	},
	'>='<Entry extends number | string | boolean>(...ops: Entry[]): boolean {
		return ops.every((op, i) => i === 0 || op >= ops[i - 1])
	},
	'&&'(...ops: boolean[]): boolean {
		return ops.every((op) => op)
	},
	'||'(...ops: boolean[]): boolean {
		return ops.some((op) => op)
	},

	'+'(...ops: number[]): number {
		return ops.reduce((a, b) => a + b, 0)
	},
	'*'(...ops: number[]): number {
		return ops.reduce((a, b) => a * b, 1)
	},
	'-'(op1: number, op2?: number): number {
		return op2 === undefined ? -op1 : op1 - op2
	},
	'!'(op: boolean): boolean {
		return !op
	},
	'~'(op: boolean): boolean {
		return !op
	},
	'/'(op1: number, op2: number): number {
		return op1 / op2
	},
	'%'(op1: number, op2: number): number {
		return op1 % op2
	},
	contains(str: string, search: string): boolean {
		return str.includes(search)
	},
	startsWith(str: string, search: string): boolean {
		return str.startsWith(search)
	},
	endsWith(str: string, search: string): boolean {
		return str.endsWith(search)
	},
	indexOf(str: string, search: string): number {
		return str.indexOf(search)
	},
	substring(str: string, start: number, length?: number): string {
		return length === undefined ? str.substring(start) : str.substring(start, start + length)
	},
	toLowerCase(str: string): string {
		return str.toLowerCase()
	},
	toUpperCase(str: string): string {
		return str.toUpperCase()
	},
	trim(str: string): string {
		return str.trim()
	},
	concat(...strs: string[]): string {
		return strs.join('')
	},
	replace(str: string, search: string, replace: string): string {
		return str.replace(search, replace)
	},
	length(str: string): number {
		return str.length
	},
	isEmpty(str: string): boolean {
		return str.length === 0
	},
	isNullOrEmpty(str: string): boolean {
		return str == null || str.length === 0
	},

	abs(op: number): number {
		return Math.abs(op)
	},
	acos(op: number): number {
		return Math.acos(op)
	},
	asin(op: number): number {
		return Math.asin(op)
	},
	atan(op: number): number {
		return Math.atan(op)
	},
	atan2(op1: number, op2: number): number {
		return Math.atan2(op1, op2)
	},
	ceil(op: number): number {
		return Math.ceil(op)
	},
	cos(op: number): number {
		return Math.cos(op)
	},
	exp(op: number): number {
		return Math.exp(op)
	},
	floor(op: number): number {
		return Math.floor(op)
	},
	log(op: number): number {
		return Math.log(op)
	},
	max(...ops: number[]): number {
		return Math.max(...ops)
	},
	min(...ops: number[]): number {
		return Math.min(...ops)
	},
	pow(op1: number, op2: number): number {
		return op1 ** op2
	},
	round(op: number): number {
		return Math.round(op)
	},
	sin(op: number): number {
		return Math.sin(op)
	},
	sqrt(op: number): number {
		return Math.sqrt(op)
	},
	tan(op: number): number {
		return Math.tan(op)
	},

	'??'<Entry>(op1: Entry | null, op2: Entry): Entry {
		return op1 ?? op2
	},
	'?:'<Entry>(op1: boolean, op2: Entry, op3: Entry): Entry {
		return op1 ? op2 : op3
	},
	isNull(op: any): boolean {
		return op == null
	},
	isNotNull(op: any): boolean {
		return op != null
	},

	like(op: string, pattern: string): boolean {
		const regex = new RegExp(`^${pattern.replace(/%/g, '.*').replace(/_/g, '.')}$`)
		return regex.test(op)
	},
}
