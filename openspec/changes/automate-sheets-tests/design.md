# Design

## Context

See proposal.md for motivation. `live.contract.test.ts` currently succeeds without assertions when its spreadsheet variable is absent and deliberately fails when present. Its commented transport-JSON configuration has no implementation. Fake discovery/query/write tests already exist, and `auth-browser.test.ts` tests HTTP mapping with injected fetch responses.

`createFetchSheetsTransport(getToken, { fetchFn })` already supplies all provider operations over Sheets v4 and defers browser-only GIS loading until login is requested. It can therefore be used from Node with global fetch and a test-owned token supplier. `GoogleSheetsStore` owns no authentication. Current examples mentioning `directCrud` are stale: the fixture uses the store's native table write surface; new tests must follow the actual code.

`fixtures/sheets-fe` is Vite-based, workspace-excluded, and installs core/Sheets tarballs. Its refresh script builds the fixture but has no browser assertions. The shared `scripts/browser/harness.mjs` and IndexedDB check provide Chromium/CDP startup, static serving, fixed port handling, and cleanup. No GitHub Actions workflow currently exists. The general release gate already builds this fixture and must not begin acquiring credentials.

## Goals / Non-Goals

**Goals:** Validate the actual REST transport against Google, preserve independent raw-API assertions, make resource ownership and cleanup explicit, and exercise the packed UI without remote services.

**Non-Goals:** Provider API redesign, new transaction/version guarantees, an emulator represented as live coverage, Google login automation, production auth helpers, remote resource provisioning during ordinary tests, or publication-status changes.

## Decisions

### Separate commands and lazy credential acquisition

Add root `test:sheets:live`, `test:sheets:browser`, and `test:sheets:cleanup` commands. Only the live/cleanup entry points opt into network access and load the auth helper. The live runner validates configuration before spawning a narrowly selected Mocha suite. Normal test collection defines a skipped live suite without importing the helper or reading credentials. Use the same explicit opt-in mechanism for package-local runs; ambient credential variables alone never enable it. Run from the repository root with tsx and source resolution so source/built instances cannot diverge.

Retain current fake tests. Mock-only failure scenarios (quota, malformed responses, uncertain append) remain deterministic transport tests; do not generate quota exhaustion or arbitrary outages against Google. The explicit live command fails if configuration is missing, unlike ordinary tests' honest skip. This separates external-service availability from credential-free verification.

### Reuse production fetch transport with test-only ADC

Add `google-auth-library` only as a development dependency, with a compatible pinned/resolved version in the lockfile. The test helper obtains Application Default Credentials and requests the spreadsheets scope. CI uses `google-github-actions/auth` with Workload Identity Federation through an impersonated test service account, configured via repository/environment variables. Local developers use externally prepared ADC or service-account impersonation. No JSON credential blob, login popup, long-lived CI service-account key, or provider constructor change is needed.

Configuration comprises `GOOGLE_SHEETS_TEST_SPREADSHEET_ID` plus standard externally configured ADC. Remove the unused transport-JSON suggestion. Share the designated spreadsheet with the test service account as editor and enable Sheets API in its project. Test setup creates worksheets inside that spreadsheet rather than creating/deleting Drive files, avoiding Drive permissions and service-account file-ownership constraints. The normal browser OAuth flow is independent and remains available.

Alternative: reuse an exported browser access token. Rejected because short token expiry and interactive renewal defeat unattended runs. Static account keys are also unnecessary given federation support.

### Own disposable worksheets rather than resetting a shared Users table

Generate a run identifier including a timestamp and random suffix. Allocate worksheet IDs/titles and unique native table names for this run. First create each worksheet and a sheet-level developer-metadata ownership marker in one atomic setup batch; keep the run ID, creation time, and exact sheet IDs in memory as soon as allocated. Seed header/data cells and add explicitly typed native tables through raw API calls. Keep returned native table IDs and boundedly poll metadata readiness before starting assertions.

Use a same-sheet side-by-side Users/Departments case plus independent worksheets for destructive row-movement and formula cases. Fixed seeds include numbers, text, booleans, blanks, quoted strings, formulas, and unrelated sentinel cells. Per-case isolation prevents one scenario's physical row deletion from changing another case's oracle. Avoid fixed shared names, broad clears, and resetting the whole spreadsheet.

Teardown deletes owned sheet IDs in `finally` and on handled interruption, with a finite deadline. Report original and cleanup failures separately. If a setup mutation's response is lost, reconcile by exact allocated ID/run marker before cleanup; do not blindly repeat creation or append. Hard cancellation is handled by `test:sheets:cleanup`, which selects only recognized title-prefix AND ownership-marker matches older than 24 hours within the configured spreadsheet. Active jobs have a 15-minute timeout, so age-qualified cleanup excludes active runs. Mismatching/malformed markers are reported and never deleted automatically. Cleanup failure keeps the run nonzero and prints only safe identifiers.

### Observe writes independently of provider decoding

Construct `GoogleSheetsStore` over the real `createFetchSheetsTransport` and declare logical keys for the generated tables. Spy at the transport/request boundary for zero-I/O composition and request counts while forwarding actual requests unchanged. Use native table writes and count/returning contracts actually supported by the store.

After provider operations, verify both provider results and raw Sheets grid values, formula text, developer metadata, and neighboring sentinels. Raw observations use a small test-only REST helper, not provider decoding or the same expected-value computation. Key cases are repeated preparation, append growth, partial updates, logical deletes, preserved formulas, stable metadata after physical row deletion, and missing targets. For movement/missing-target races, a one-shot transport wrapper performs the raw row deletion after identity selection but before the addressed operation, then forwards the real request; this makes timing deterministic without replacing Google responses.

Use bounded polling only for setup propagation and observing asynchronous formula results. Polling has fixed expectations, a deadline, and does not replay mutations or restart a failed scenario. Do not retry failed assertions into eventual success. Report scenario, provider operation, and safe worksheet/table IDs on failure; never dump authenticated requests or complete credentials.

### Browser mocks sit at external boundaries

Add fixture `test:browser` and a root runner following `check-idb-fixture.mjs`: refresh tarballs, clean install, production build, then Chromium assertions. Extend the shared harness with reusable pre-navigation script injection and request interception. Supply a synthetic GIS token client before navigation and intercept the GIS script URL; intercept known Sheets REST endpoints with stateful, deterministic HTTP fixtures derived from existing transport-test shapes. Deny unexpected external requests.

Keep normal fixture code unchanged wherever possible: do not add a production test-login flag or replace its provider with `FakeSheetsTransport`. Exercise real DOM controls and the shipped authentication/transport/provider stack. Track requests to assert bearer use, metadata addressing, absence of writes on formula errors, and a single uncertain append attempt. Verify logout, AUTH/no-retry, FORMULA_CELL, INDETERMINATE, no token in output/storage, and request diagnostics. Mock credentials are never usable outside the harness. Preserve the manual real-GIS login/consent checklist and label browser coverage as mocked.

Alternative: automate an actual Google account in Chromium. Rejected because consent, account challenges, and session expiry would make it fragile and add unrelated account credential handling.

### CI separates offline confidence from live service evidence

Create a credential-free browser workflow for pull requests and trusted branch pushes, and a live workflow for manual dispatch and a weekly schedule on the default branch. The live job has `contents: read` and `id-token: write`, a 15-minute timeout, service-account impersonation, and a WIF trust condition restricted to the repository and trusted ref. No live execution from fork PRs or `pull_request_target`. Avoid interpolating PR-provided refs into the live checkout. Missing live configuration fails preflight.

Both jobs install the pinned toolchain and use frozen workspace dependencies. The browser job installs Chromium and sets `CHROME_PATH` explicitly. Pin actions to reviewed immutable revisions during implementation. Upload only redacted failure summaries/request counts; exclude token-bearing headers and auth credential files. The live workflow runs expired-resource cleanup and the live command. Document this command as the explicit Sheets-specific release check; retain the credential-free general release gate and avoid a mandatory network call in npm lifecycle hooks.

## Risks / Trade-offs

- Google API behavior differs from mocks → require a real live pass covering native table append and row metadata, independently observed with raw reads; do not mark live evidence complete from fake passes.
- Propagation or formula calculation is delayed → bounded setup/observation polling with clear stage deadlines and no mutation replay.
- Partial setup or interrupted jobs leave worksheets → atomic ownership marker creation, exact-ID teardown, and age-qualified cleanup.
- Shared spreadsheet permits races → unique run resources and no cross-run clears; test concurrency explicitly.
- Browser response mocks drift → retain production transport code, reuse response-shape fixtures where practical, and use the independent live suite for Google compatibility.
- Auth configuration is external to this repository → provide precise setup steps and make explicit live invocation fail on misconfiguration. Actual cloud/CI identifiers are operator-supplied values, not unresolved design decisions.
- Existing provider/fixture mismatches may surface → fix only behavior required by existing provider specs, with focused regressions; report any change requiring a new API contract for a separate proposal.

## Migration Plan

1. Introduce explicit command preflight, real-test helpers, and deterministic harness tests. Replace the placeholder without enabling live access in normal tests.
2. Add isolated live scenarios and cleanup, then packed Chromium coverage and separate workflow definitions.
3. Configure the external test identity/spreadsheet, run one real live pass, and record redacted evidence. Validate repeated and concurrent runs and cleanup failure behavior.
4. Update developer/fixture/docs-site instructions without adding publication-status commentary. Retain the manual real-login checklist.
5. Rollback consists of disabling the dedicated workflows/commands and removing recognized expired resources. No runtime data model or provider API migration is required.

References: Google Sheets native tables guide (https://developers.google.com/workspace/sheets/api/guides/tables), Sheets scopes (https://developers.google.com/workspace/sheets/api/scopes), and Google CI federation guidance (https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines).
