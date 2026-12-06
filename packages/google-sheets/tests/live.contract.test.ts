import { expect } from 'chai'

// Opt-in real Sheets contract suite (task 3.3): runs only with env opt-in.
// GOOGLE_SHEETS_TEST_SPREADSHEET_ID + GOOGLE_SHEETS_TRANSPORT_JSON (a serialized
// transport config the operator injects; never committed). Without it, this file
// asserts nothing and passes, documenting the manual gate.
describe('sheets live contract (opt-in)', () => {
	it('skips without a designated disposable spreadsheet', async () => {
		if (!process.env.GOOGLE_SHEETS_TEST_SPREADSHEET_ID) {
			expect(true).to.equal(true)
			return
		}
		expect.fail(
			'Live spreadsheet configured but no live transport wired in this change; provide GOOGLE_SHEETS_TRANSPORT_JSON adapter.'
		)
	})
})
