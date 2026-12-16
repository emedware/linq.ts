// Typed failures for the PostgREST provider.
//
// - UnsupportedPostgrestExpressionError: the composed lambda/shape cannot be
//   translated (raised before any request).
// - PostgrestRequestError: the service answered with a non-2xx status; the
//   HTTP status and the service error code/message are preserved.
// - PostgrestPaginationError: paged reads cannot be proven complete
//   (missing Content-Range, no unique keys, page budget, non-progress).

export class UnsupportedPostgrestExpressionError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'UnsupportedPostgrestExpressionError'
	}
}

export class PostgrestRequestError extends Error {
	readonly status: number
	readonly code: string | null
	readonly serviceMessage: string
	constructor(status: number, code: string | null, serviceMessage: string) {
		super(
			`PostgREST request failed with HTTP ${status}` +
				(code ? ` (code ${code})` : '') +
				(serviceMessage ? `: ${serviceMessage}` : '')
		)
		this.name = 'PostgrestRequestError'
		this.status = status
		this.code = code
		this.serviceMessage = serviceMessage
	}
}

export class PostgrestPaginationError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'PostgrestPaginationError'
	}
}
