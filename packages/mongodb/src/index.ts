// @linq.ts/mongodb: read-only MongoDB aggregation provider (see README.md).

export type {
	Document,
	MongoAggregateOptions,
	MongoCollectionLike,
	MongoCursorLike,
	MongoDbLike,
} from './mongo-types'
export { MongoProvider } from './provider'
export type { MongoCodec, MongoCodecs, MongoProviderOptions } from './provider-options'
export { MongoQueryable } from './queryable'
export type { MongoCollectionSchema, MongoFieldDecl, MongoScalarKind, MongoSchema } from './schema'
