// Shared provider option types (codecs + schema), imported by decode + index.
import type { MongoCollectionSchema } from './schema'

export type { MongoCollectionSchema }
export type MongoCodec<Decoded = unknown> = (raw: unknown) => Decoded
export type MongoCodecs = Record<string, MongoCodec>
export interface MongoProviderOptions {
	/** Per-collection scalar schemas for evaluated paths. Raw reads need none. */
	schemas?: Record<string, MongoCollectionSchema>
	/** Explicit optional result codecs applied post-read (never query semantics). */
	codecs?: MongoCodecs
}
