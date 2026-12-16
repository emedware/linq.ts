// Caller-owned transport + option types for the PostgREST provider.
//
// The provider never owns credentials: authentication headers come from the
// caller's `headers` supplier at execution time (fresh per terminal, never
// from the query objects) and are never stored on queryables or plans.

/** Fetch-like response surface the provider reads (structural subset of `Response`). */
export interface PostgrestResponseLike {
	status: number
	ok: boolean
	headers: { get(name: string): string | null }
	text(): Promise<string>
}

/** Fetch-like transport the caller injects. Matches the `fetch` call shape we use. */
export type PostgrestFetch = (
	url: string,
	init: {
		method: string
		headers: Record<string, string>
		signal?: AbortSignal
	}
) => Promise<PostgrestResponseLike>

export type PostgrestHeaders = Record<string, string>

/** Per-resource declaration: unique pagination keys make multi-page reads safe. */
export interface PostgrestResource {
	/**
	 * Columns that together uniquely identify a row, appended (ascending) to
	 * the user's ordering as a deterministic tie-breaker. Required whenever a
	 * read needs more than one server-capped page; without them the provider
	 * fails explicitly instead of returning a partial/unstable result.
	 */
	uniqueKeys?: readonly string[]
}

export interface PostgrestProviderOptions {
	/** Base URL of the PostgREST endpoint, e.g. `https://db.example.com/rest/v1`. */
	baseUrl: string
	/** Injected transport. Defaults to the global `fetch` when available. */
	fetch?: PostgrestFetch
	/**
	 * Per-execution header supplier (e.g. a fresh auth token). Called once per
	 * terminal execution — never at composition time — so token rotation
	 * between executions is honored. Authentication lives here, never on
	 * query objects.
	 */
	headers?: () => PostgrestHeaders | Promise<PostgrestHeaders>
	/** Requested page size (rows per HTTP request). Default 100. */
	pageSize?: number
	/** Hard upper bound on pages fetched per terminal. Default 1000. */
	maxPages?: number
	/** Per-resource declarations keyed by exposed resource name. */
	resources?: Record<string, PostgrestResource>
	/** Cancellation signal forwarded to every request. */
	signal?: AbortSignal
}
