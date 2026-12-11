// Test-only live Sheets configuration + redacted diagnostics.
//
// Zero dependencies, zero network, zero credential access: importing this
// module never touches Google. The auth helper (./auth.ts) is loaded only by
// explicit live entry points via dynamic import, so ordinary test collection
// never evaluates it (see live.contract.test.ts skip-path guard).

/** Explicit opt-in flag: ambient credential variables alone never enable live runs. */
export const LIVE_FLAG = 'LINQ_SHEETS_LIVE'
/** Designated disposable spreadsheet shared with the test service account. */
export const SPREADSHEET_VAR = 'GOOGLE_SHEETS_TEST_SPREADSHEET_ID'
/** Least-privilege scope for every live run (spreadsheets only). */
export const LIVE_SCOPE = 'https://www.googleapis.com/auth/spreadsheets'

export interface LiveConfig {
	spreadsheetId: string
}

/** True only when explicitly opted in AND a spreadsheet is designated. */
export function liveOptInEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return env[LIVE_FLAG] === '1' && (env[SPREADSHEET_VAR] ?? '').trim().length > 0
}

/**
 * Validate explicit live configuration before any mutation. Throws an
 * actionable error naming the missing variable; never touches the network.
 */
export function resolveLiveConfig(env: NodeJS.ProcessEnv = process.env): LiveConfig {
	if (env[LIVE_FLAG] !== '1') {
		throw new Error(
			`Live Sheets tests are opt-in: set ${LIVE_FLAG}=1 and ${SPREADSHEET_VAR}=<disposable-spreadsheet-id>. ` +
				`Ordinary tests skip live coverage without Google requests. ` +
				`Run via: pnpm test:sheets:live`
		)
	}
	const spreadsheetId = (env[SPREADSHEET_VAR] ?? '').trim()
	if (!spreadsheetId) {
		throw new Error(
			`Missing ${SPREADSHEET_VAR}: designate the disposable test spreadsheet shared with the ` +
				`test service account (editor). See packages/google-sheets/README.md "Live contract tests".`
		)
	}
	return { spreadsheetId }
}

/** Strip bearer tokens, private keys, and auth URLs from diagnostics output. */
export function redactLiveText(input: string): string {
	return input
		.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/g, 'Bearer <redacted>')
		.replace(/ya29\.[A-Za-z0-9._-]+/g, '<redacted-token>')
		.replace(/-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g, '<redacted-key>')
}

/** One-line redacted failure summary: stage + code/context, never credentials. */
export function liveFailureSummary(stage: string, err: unknown): string {
	const e = err as { code?: unknown; message?: unknown; context?: unknown }
	const code = typeof e?.code === 'string' ? ` code=${e.code}` : ''
	const context = e?.context != null ? ` context=${JSON.stringify(e.context).slice(0, 300)}` : ''
	const message = err instanceof Error ? err.message : String(err)
	return redactLiveText(`[${stage}]${code} ${message.slice(0, 500)}${context}`)
}
