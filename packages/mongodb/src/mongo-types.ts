// Minimal structural MongoDB driver surface the provider compiles against.
export interface MongoCursorLike<T> extends AsyncIterable<T> {
	close(): Promise<void> | void
}
export interface MongoAggregateOptions {
	batchSize?: number
	signal?: AbortSignal
}
export interface MongoCollectionLike<T = Record<string, unknown>> {
	aggregate(pipeline: Document[], options?: MongoAggregateOptions): MongoCursorLike<T>
	collectionName: string
}
export interface MongoDbLike {
	collection<T = Record<string, unknown>>(name: string): MongoCollectionLike<T>
	databaseName: string
}
/** BSON-able pipeline document: plain JSON-compatible nesting plus literals. */
export type Document = Record<string, unknown>
