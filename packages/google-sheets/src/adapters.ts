// Auth adapter docs: wrap a Google client or fetch in a SheetsTransport.
// This module ships only the documented shape + a fetch-based helper factory.
// Applications own OAuth/service-account setup and token refresh.
import type { SheetsTransport } from './types'

export interface GoogleApiClient {
	request(opts: { url: string; method: string; body?: unknown }): Promise<unknown>
}

/** Documented adapter contract: implement SheetsTransport over an authed client. */
export function wrapGoogleClient(
	_client: GoogleApiClient
): Pick<SheetsTransport, 'getSpreadsheetMetadata'> {
	throw new Error(
		'wrapGoogleClient is a documented adapter shape: implement SheetsTransport methods over your authenticated googleapis client (see README).'
	)
}
