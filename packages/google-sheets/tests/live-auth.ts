// Test-only Google authentication for the explicit live contract suite.
//
// Loaded ONLY via dynamic import from explicit live entry points
// (scripts/sheets-live.mjs, live.contract scenarios). Static imports of this
// module from ordinary test files are a fence violation — see
// scripts/check-sheets-live-fence.mjs.
//
// Local runs reuse externally configured credentials (ADC or impersonation);
// CI uses google-github-actions/auth Workload Identity Federation. No JSON key
// blob, login popup, or provider constructor change is involved.
import { LIVE_SCOPE } from './setup'

export interface LiveTokenSupplier {
	(): Promise<string>
	/** Redacted source label for diagnostics (never credential content). */
	readonly source: string
}

/**
 * Acquire a least-privilege token supplier via Application Default Credentials
 * (GOOGLE_APPLICATION_CREDENTIALS / gcloud ADC / GCE metadata). The
 * google-auth-library import stays inside this function so merely importing
 * this module performs zero I/O and ordinary tests never evaluate it.
 */
export async function acquireLiveTokenSupplier(): Promise<LiveTokenSupplier> {
	// Lazy: keeps google-auth-library out of ordinary test collection and
	// out of every bundle unless the explicit live path imports this file.
	const { GoogleAuth } = await import('google-auth-library')
	// Request the least-privilege spreadsheets scope explicitly AND force a
	// scoped refresh: user-credential ADCs carry broad cloud-platform scopes
	// by default, which the Sheets API rejects with 403 insufficient scopes.
	const auth = new GoogleAuth({ scopes: [LIVE_SCOPE] })
	let scopedClient: {
		getAccessToken: () => Promise<string | { token?: string | null }>
	}
	try {
		const client = await auth.getClient()
		const asRecord = client as unknown as Record<string, unknown>
		if (typeof asRecord.addSharedMetadataHeaders !== 'function') {
			const maybeScoped = await (
				client as unknown as {
					withScopes?: (scopes: string[]) => Promise<unknown>
				}
			).withScopes?.([LIVE_SCOPE])
			if (
				maybeScoped &&
				typeof (maybeScoped as { getAccessToken?: unknown }).getAccessToken === 'function'
			) {
				scopedClient = maybeScoped as {
					getAccessToken: () => Promise<string | { token?: string | null }>
				}
			} else {
				scopedClient = client as unknown as {
					getAccessToken: () => Promise<string | { token?: string | null }>
				}
			}
		} else {
			scopedClient = client as unknown as {
				getAccessToken: () => Promise<string | { token?: string | null }>
			}
		}
	} catch (err) {
		throw new Error(
			`Sheets live auth failed (Application Default Credentials): ${(err as Error)?.message ?? err}. ` +
				`Locally: run 'gcloud auth application-default login' with a principal that can impersonate ` +
				`the test service account, or set GOOGLE_APPLICATION_CREDENTIALS. ` +
				`CI: google-github-actions/auth with Workload Identity Federation (see docs).`
		)
	}
	let cached: { token: string; expiresAt: number } | null = null
	const supplier = async (): Promise<string> => {
		const now = Date.now()
		if (cached && cached.expiresAt - 60_000 > now) return cached.token
		let token: string | null | undefined
		try {
			const res = await scopedClient.getAccessToken()
			token = typeof res === 'string' ? res : res?.token
		} catch (err) {
			throw new Error(
				`Sheets live auth failed (Application Default Credentials): ${(err as Error)?.message ?? err}. ` +
					`Locally: run 'gcloud auth application-default login' with a principal that can impersonate ` +
					`the test service account, or set GOOGLE_APPLICATION_CREDENTIALS. ` +
					`CI: google-github-actions/auth with Workload Identity Federation (see docs).`
			)
		}
		if (!token) {
			throw new Error(
				'Sheets live auth returned no access token (ADC misconfigured or impersonation denied). ' +
					`Locally: check 'gcloud auth application-default login'; CI: check WIF + impersonation.`
			)
		}
		cached = { token, expiresAt: now + 3_500_000 }
		return token
	}
	Object.defineProperty(supplier, 'source', { value: 'adc:spreadsheets' })
	return supplier as LiveTokenSupplier
}
