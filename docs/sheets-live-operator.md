# Sheets live-test operator setup (external, once)

The `sheets-live` workflow runs ONLY on `refs/heads/main` via manual dispatch
or the Monday schedule. It never runs on forks, `pull_request_target`, or
untrusted refs. All identifiers below are operator-supplied repository/environment
variables - no values are embedded in this repo.

## 1. Google Cloud project

- Enable the Sheets API (`sheets.googleapis.com`) in the test project.
- Create a dedicated test service account (least privilege; Sheets scope only
  at runtime: `https://www.googleapis.com/auth/spreadsheets`).
- Create a disposable test spreadsheet; share it with the test service account
  as **editor**. The suite creates uniquely named worksheets + native tables
  inside this spreadsheet and removes them on teardown; the spreadsheet itself
  is never deleted.

## 2. Workload Identity Federation (no keys)

- Create a WIF pool + GitHub OIDC provider trusting THIS repository and the
  `main` ref only (attribute condition on `assertion.repository` and
  `assertion.ref`).
- Allow impersonation of the test service account from the federated identity
  (`roles/iam.workloadIdentityUser` + `roles/iam.serviceAccountTokenCreator`).
- No long-lived service-account keys. No JSON blobs in CI.

## 3. Repository variables (all non-secret)

| Variable | Meaning |
| --- | --- |
| `GCP_WIF_PROVIDER` | full WIF provider resource name |
| `GCP_TEST_SERVICE_ACCOUNT` | test service-account email |
| `GOOGLE_SHEETS_TEST_SPREADSHEET_ID` | disposable spreadsheet ID |

## 4. Run + verify

- `Actions > sheets-live > Run workflow` (or wait for Monday).
- Missing configuration fails preflight (`check-live-preflight.mjs`) before
  any mutation - this is the EXPECTED outcome until setup is complete.
- On failure, download `sheets-live-redacted-summary`: stage names, request
  counts, and safe resource IDs only. Bearer/key material is never uploaded.
- Record one real pass + repeat + concurrent runs as redacted evidence before
  marking task 5.3 complete. Never substitute fake passes for live evidence.

## 5. Cleanup

- `node scripts/sheets/run-cleanup.mjs` removes only title-prefix +
  well-formed-marker worksheets older than 24h inside the configured
  spreadsheet. Active runs, unrelated sheets, and foreign spreadsheets are
  preserved.
