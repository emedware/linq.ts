// Scalar schema declarations for queried document paths.
//
// Raw reads preserve missing fields and driver-native BSON values untouched.
// Any evaluated expression (filter, sort, projection, join key, group key,
// aggregate argument) must reference a declared scalar path: querying an
// undeclared field fails before any command runs, instead of guessing types
// from TypeScript or scanning samples.
export type MongoScalarKind = 'number' | 'string' | 'boolean'
export interface MongoFieldDecl {
	/** Declared scalar kind of the evaluated value. */
	kind: MongoScalarKind
	/** `true` when the value may be missing or explicit null (both normalize to null). */
	nullable?: boolean
}
export type MongoCollectionSchema = Record<string, MongoFieldDecl>
/** Per-collection scalar schemas, keyed by collection name. */
export type MongoSchema = Record<string, MongoCollectionSchema>
/** Optional per-field decode applied to materialized values (never affects query semantics). */
export type MongoCodec<Decoded = unknown> = (raw: unknown) => Decoded
export type MongoCodecs = Record<string, MongoCodec>
export interface MongoFieldSchema {
	path: string
	def: MongoFieldDecl
}
/** Normalize a dotted path to its dot-joined form (`a.b.c`). */
export function normalizeFieldPath(path: string): string {
	return path
		.split('.')
		.map((p) => p.trim())
		.join('.')
}
/** Collect schema entries, validating dotted-path shape. */
export function schemaEntries(schema: MongoCollectionSchema | undefined): MongoFieldSchema[] {
	if (!schema) return []
	return Object.entries(schema).map(([path, def]) => {
		if (!path || path.split('.').some((p) => p.length === 0 || p.startsWith('$'))) {
			throw new Error(
				`MongoDB scalar schema declares invalid field path '${path}': use non-empty dotted components without a '$' prefix.`
			)
		}
		if (def.kind !== 'number' && def.kind !== 'string' && def.kind !== 'boolean') {
			throw new Error(
				`MongoDB scalar schema for '${path}' declares unsupported kind '${(def as { kind?: unknown }).kind}': use 'number' | 'string' | 'boolean'.`
			)
		}
		return { path: normalizeFieldPath(path), def }
	})
}
/** Look up a declared field by normalized dotted path. */
export function lookupField(
	schema: MongoCollectionSchema | undefined,
	path: string
): MongoFieldDecl | null {
	if (!schema) return null
	const norm = normalizeFieldPath(path)
	const direct = schema[norm]
	if (direct) return direct
	for (const [k, v] of Object.entries(schema)) {
		if (normalizeFieldPath(k) === norm) return v
	}
	return null
}
