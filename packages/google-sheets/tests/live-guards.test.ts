// Deterministic guards for the explicit live opt-in contract (task 1.1/1.2):
// ordinary collection reports a real skip with credential variables present,
// performs zero Google requests, and never loads the test-only auth helper.
import { expect } from 'chai'
import { GoogleSheetsStore } from '../src/provider'
import {
	LIVE_FLAG,
	liveFailureSummary,
	liveOptInEnabled,
	redactLiveText,
	resolveLiveConfig,
} from './setup'

describe('sheets live opt-in guards (no Google access)', () => {
	it('requires both the explicit flag and a designated spreadsheet', () => {
		expect(
			liveOptInEnabled({ [LIVE_FLAG]: '1', GOOGLE_SHEETS_TEST_SPREADSHEET_ID: 'abc' } as never)
		).to.equal(true)
		expect(
			liveOptInEnabled({ [LIVE_FLAG]: '0', GOOGLE_SHEETS_TEST_SPREADSHEET_ID: 'abc' } as never)
		).to.equal(false)
		// Ambient credential variables alone never enable live runs.
		expect(
			liveOptInEnabled({
				GOOGLE_SHEETS_TEST_SPREADSHEET_ID: 'abc',
				GOOGLE_APPLICATION_CREDENTIALS: '/tmp/creds.json',
			} as never)
		).to.equal(false)
		expect(liveOptInEnabled({ [LIVE_FLAG]: '1' } as never)).to.equal(false)
	})

	it('explicit preflight fails before mutation with actionable guidance', () => {
		expect(() => resolveLiveConfig({} as never)).to.throw(/LINQ_SHEETS_LIVE/)
		expect(() => resolveLiveConfig({ [LIVE_FLAG]: '1' } as never)).to.throw(
			/GOOGLE_SHEETS_TEST_SPREADSHEET_ID/
		)
		const cfg = resolveLiveConfig({
			[LIVE_FLAG]: '1',
			GOOGLE_SHEETS_TEST_SPREADSHEET_ID: '  ss123  ',
		} as never)
		expect(cfg.spreadsheetId).to.equal('ss123')
	})

	it('redacts bearer tokens and private keys from diagnostics', () => {
		const dirty =
			'GET failed Bearer ya29.abcdef123; key -----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY----- done'
		const clean = redactLiveText(dirty)
		expect(clean).to.not.contain('ya29.')
		expect(clean).to.not.contain('secret')
		expect(clean).to.contain('<redacted')
		expect(liveFailureSummary('auth', new Error('boom Bearer ya29.xyz'))).to.not.contain('ya29.xyz')
	})

	it('auth helper stays unloaded in ordinary test collection', async () => {
		// The live contract skip path must not evaluate live-auth.ts. In the
		// explicit live process the helper is EXPECTED to be loaded, so this
		// guard only applies to ordinary (non-opt-in) collection.
		if (process.env.LINQ_SHEETS_LIVE === '1') {
			expect(process.env.LINQ_SHEETS_LIVE).to.equal('1')
			return
		}
		const loaded = Object.keys(require.cache ?? {}).some(
			(p) => p.includes('live-auth') || p.includes('google-auth-library')
		)
		expect(loaded).to.equal(false)
	})

	it('supplier failures surface redacted auth diagnostics without network', async () => {
		// Simulate a token-supplier failure through the production fetch
		// transport: provider surfaces AUTH with no token material.
		const { createFetchSheetsTransport } = await import('../src/auth-browser.js')
		let calls = 0
		const transport = createFetchSheetsTransport(
			async () => {
				calls++
				throw new Error('ADC unavailable (no credentials); Bearer ya29.should-redact')
			},
			{ backoffBaseMs: 1 }
		)
		const provider = new GoogleSheetsStore({ spreadsheetId: 'ss1' }, transport)
		try {
			await provider.from('Users').toArray()
			expect.fail('expected AUTH')
		} catch (e) {
			const err = e as { code?: string; message?: string }
			expect(err.code).to.equal('AUTH')
			expect(String(err.message)).to.not.contain('ya29.should-redact')
			expect(calls).to.equal(1)
		}
	})
})
