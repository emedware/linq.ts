# Tasks

## 1. Explicit execution and authentication

- [ ] 1.1 Replace the placeholder live-suite behavior with explicit opt-in collection and add `test:sheets:live` preflight/runner. Verify ordinary tests report a real skip even with credential variables present, make zero Google requests, and never load the auth helper; verify explicit missing/invalid configuration exits nonzero before mutation.
- [ ] 1.2 Add test-only ADC token acquisition with the spreadsheets scope and reuse the production fetch transport in Node. Verify token refresh/supplier failures and redacted diagnostics with deterministic tests; confirm the auth dependency stays out of runtime dependencies and browser bundles.
- [ ] 1.3 Document spreadsheet/service-account sharing, Sheets API enablement, local ADC/impersonation, variables, and command outcomes in provider/fixture developer guidance. Remove the unused transport-JSON setup suggestion and verify documented local preflight behavior.

## 2. Disposable native resources and cleanup

- [ ] 2.1 Implement per-run IDs, explicitly owned worksheets, deterministic typed native tables, and bounded metadata-readiness polling. Verify request shapes with transport fixtures, partial-setup cleanup, duplicate-run isolation, and no broad worksheet/spreadsheet resets.
- [ ] 2.2 Implement exact-ID teardown and uncertain-setup reconciliation, preserving original failures alongside cleanup errors. Verify success/failure/interruption paths, mutation requests are never blindly replayed, and teardown deadlines produce nonzero status plus safe resource IDs.
- [ ] 2.3 Add `test:sheets:cleanup` selecting recognized title-prefix and ownership-marker matches older than 24 hours within the configured spreadsheet. Verify active, unrelated, malformed-marker, and foreign-spreadsheet resources are preserved; document the cleanup command and leftover recovery.

## 3. Real provider contracts

- [ ] 3.1 Add live deferred-composition, native schema/type/blank, same-sheet table-boundary, fresh-read, and fixed query-result scenarios. Verify zero composition requests and compare provider results with raw API observations and fixed seed expectations.
- [ ] 3.2 Add live repeated preparation and insert/update/logical-delete scenarios through the actual store/table execution APIs. Verify affected counts and supported returning results, metadata uniqueness, append growth, partial writes, neighboring-table/sentinel preservation, and independent raw cell observations after each mutation.
- [ ] 3.3 Add deterministic row-movement and missing-target live scenarios using one-shot raw row deletion between identity selection and the addressed operation. Verify writes follow moved metadata, missing targets never overwrite replacement rows, and each scenario has isolated resources.
- [ ] 3.4 Add live formula-effective-value, ordinary-patch preservation, and rejected formula-overwrite scenarios. Verify formula text and effective values through raw API reads with bounded calculation polling; keep quota and uncertain-append fault injection in deterministic transport tests.
- [ ] 3.5 Add scenario/stage diagnostics and request counts without credential material. Verify fixed assertion failures fail immediately, read/setup polls terminate, and provider-plus-raw verification disagreements produce actionable failure output.

## 4. Packed browser fixture

- [ ] 4.1 Extend the shared Chromium harness with pre-navigation script injection and endpoint interception; add fixture `test:browser` and root `test:sheets:browser` that refresh tarballs and run the production build. Verify missing-browser/build/startup failures, fixed port handling, finite deadlines, and no regression to the existing IndexedDB check.
- [ ] 4.2 Implement synthetic GIS and stateful Sheets HTTP fixtures at the external boundaries without replacing the provider or adding a production auth bypass. Verify unexpected external requests fail and login/discovery/query/preparation/insert/update/delete execute through the packed transport with fixed DOM and request assertions.
- [ ] 4.3 Add browser logout/expired-auth, formula-overwrite, and uncertain-append cases. Verify contextual UI errors, bearer use, no token in browser storage/logs/failure artifacts, no formula replacement write, and exactly one uncertain append attempt.
- [ ] 4.4 Update fixture and relevant docs-site testing guidance to distinguish mocked browser checks, live API checks, and manual actual-GIS login/consent. Verify commands, fixed port, prerequisites, and tarball resolution instructions match the fixture; add no publication-deferral commentary.

## 5. Separate CI jobs and real evidence

- [ ] 5.1 Add credential-free Sheets browser CI for PRs/trusted pushes with pinned toolchain/dependencies and an explicitly configured Chromium path. Verify workflow syntax and run the same command locally against freshly packed libraries; ensure it requires no Google credentials.
- [ ] 5.2 Add a manual/weekly default-branch live workflow using WIF service-account impersonation, restricted repository/ref trust, minimal job permissions, configuration preflight, cleanup, and a 15-minute timeout. Verify no fork/PR-target execution or untrusted-ref checkout, missing settings fail, and artifacts exclude authentication material; document operator setup without embedding identifiers/secrets.
- [ ] 5.3 Once the operator supplies the external test project, shared spreadsheet, and federation configuration, run a real live pass, a repeat pass, and concurrent runs. Verify raw-API contract results, complete teardown, and expired-leftover cleanup; record redacted evidence. Keep this task incomplete if real access is unavailable, rather than substituting fake passes or claiming CI execution before it runs.

## 6. Final integration verification

- [ ] 6.1 Run the project test suite, typecheck, package builds, and import/publish checks; run `npx biome check .`. Verify ordinary suites remain credential-free, actual skips are visible, and the auth dependency does not enter published/browser runtime bundles.
- [ ] 6.2 Run `test:sheets:browser`, the existing IndexedDB browser check, `verify:release`, and the separately configured `test:sheets:live`. Verify general release verification never acquires Google credentials and all explicit commands have accurate exit status and redacted output.
- [ ] 6.3 Review and update `apps/docs-site` for changed commands/configuration, regenerate highlights where needed, and run docs checks/build. Verify examples use current store APIs and documentation matches observed automated coverage without publication-status noise.
- [ ] 6.4 Run `openspec validate automate-sheets-tests --strict` and review every spec scenario against test/evidence coverage before marking implementation complete; report missing live/cloud evidence explicitly.
