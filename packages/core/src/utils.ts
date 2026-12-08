/**
 * Map each property of an object through `mapper`, preserving keys.
 *
 * @param obj - source record
 * @param mapper - per-entry transform `(value, key) => result`
 * @returns new record with the same keys and mapped values
 * @example
 * ```ts
 * mapObject({ a: 1 }, (v) => v * 2) // { a: 2 }
 * ```
 */
export function mapObject<K extends PropertyKey, T, R>(
	obj: Record<K, T>,
	mapper: (value: T, key: K) => R
): Record<K, R> {
	return Object.fromEntries(
		(Object.entries(obj) as [K, T][]).map(([key, value]) => [key, mapper(value, key)])
	) as Record<K, R>
}

/**
 * Delegate a fixed method set to a same-instance pipeline object.
 *
 * Builds a subclass of `parent` whose prototype carries one forwarding
 * method per name in `methods`: each calls `getDelegate(this)[m](...args)`
 * and passes the result through `adapt` (identity by default). The generated
 * methods keep `Adapted`'s signatures — `Pick<Adapted, Method>` — so call
 * sites and `implements` checks see the real parameter and return types,
 * not `any`. `Adapted` defaults to `Delegate` (pure forwarding); pass a
 * different surface (e.g. sync `SyncQueryable` → async `Queryable`) together
 * with an `adapt` that performs the conversion.
 *
 * @param parent - base class to extend (abstract allowed)
 * @param methods - method names to forward (must exist on `Delegate` and `Adapted`)
 * @param getDelegate - per-instance pipeline the methods delegate to
 * @param adapt - result mapping, one localized cast per codebase convention
 * @returns concrete subclass with the forwarded methods on its prototype
 */
export function idFct<
	Parent extends abstract new (
		...args: any[]
	) => any,
	Delegate,
	Adapted = Delegate,
	Method extends keyof Delegate & keyof Adapted & string = keyof Delegate & keyof Adapted & string,
>(
	parent: Parent,
	methods: readonly Method[],
	getDelegate: (self: InstanceType<Parent>) => Delegate,
	adapt?: (result: unknown, method: Method) => unknown
): Omit<Parent, 'prototype'> &
	(new (
		...args: ConstructorParameters<Parent>
	) => Omit<InstanceType<Parent>, Method> & Pick<Adapted, Method>) {
	// Cast away `abstract` for the extends clause: the dynamic prototype
	// assignments below provide concrete implementations of the parent's
	// abstract members, so the resulting class is concrete at runtime.
	const ConcreteParent: new (...args: any[]) => any = parent as unknown as new (
		...args: any[]
	) => any
	const applyAdapt = adapt ?? ((result: unknown) => result)
	const rv = class extends ConcreteParent {
		constructor(...args: any[]) {
			super(...args)
		}
	}
	for (const m of methods) {
		;(rv.prototype as Record<string, unknown>)[m] = function (
			this: InstanceType<Parent>,
			...args: unknown[]
		) {
			const delegate = getDelegate(this) as Record<string, (...a: unknown[]) => unknown>
			return applyAdapt(delegate[m as string](...args), m)
		}
	}
	return rv as unknown as Omit<Parent, 'prototype'> &
		(new (
			...args: ConstructorParameters<Parent>
		) => Omit<InstanceType<Parent>, Method> & Pick<Adapted, Method>)
}

/**
 * Install one delegating method per name on an existing prototype: each
 * calls `getDelegate(this)[name](...args)` and returns the result as-is.
 * Same code-shape payoff as {@link idFct} but for classes that must keep
 * their own identity and generic signatures (e.g. an abstract generic
 * base): members stay declared with precise types (via `declare`, erased —
 * zero bytes, `write-only.ts` precedent) while runtime bodies come from
 * this single loop.
 *
 * Differs from `installUnsupportedStubs` (throws per name) only in the
 * per-name body — both skip names the class implements for real.
 *
 * @param proto - prototype to install the forwarders on
 * @param methods - method names to forward (must exist on the delegate)
 * @param getDelegate - per-instance pipeline the methods delegate to
 */
export function installForwardingStubs(
	proto: object,
	methods: readonly string[],
	getDelegate: (self: never) => Record<string, (...args: never[]) => unknown>
): void {
	const table = proto as Record<PropertyKey, unknown>
	for (const name of methods) {
		if (!(name in table)) {
			table[name] = function (this: unknown, ...args: never[]) {
				const delegate = getDelegate(this as never) as Record<string, (...a: never[]) => unknown>
				return delegate[name](...args)
			}
		}
	}
}
