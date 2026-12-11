# sheets-test-automation Specification

## Purpose

Provides repeatable verification of the Google Sheets provider against the real API, with unattended authentication, isolated disposable test data, and explicit live-test outcomes.

## Requirements

### Requirement: Explicit live execution and honest default outcomes

The project SHALL expose `test:sheets:live` as an explicit credential-dependent command. Ordinary tests SHALL report the live suite as skipped without contacting Google or loading live credentials. The explicit command MUST fail before mutation if its spreadsheet or authentication configuration is absent or invalid. General release verification SHALL remain credential-free.

#### Scenario: Ordinary tests with live credentials present
- **WHEN** ordinary tests or general release verification run in an environment containing Google credentials
- **THEN** the live suite is reported as skipped and no live authentication or Sheets request is attempted.

#### Scenario: Explicit command lacks configuration
- **WHEN** a caller invokes the live command without a designated test spreadsheet or usable credentials
- **THEN** it exits nonzero with actionable configuration guidance before creating or mutating test resources.

#### Scenario: Successful live run
- **WHEN** the explicit live command completes all required scenarios and cleanup
- **THEN** it exits zero and identifies each scenario as passed against the real API rather than a fake transport.

### Requirement: Unattended test authentication

Live tests SHALL authenticate without interactive browser login. CI SHALL use short-lived credentials through federation and service-account impersonation; local runs SHALL support externally configured application credentials. Credentials SHALL remain in the test harness and authenticated transport and SHALL NOT be embedded in source, fixture bundles, logs, or failure artifacts.

#### Scenario: CI authenticates without stored account keys
- **WHEN** the configured trusted CI job starts a live run
- **THEN** it obtains scoped short-lived credentials as the test service account and accesses the designated shared test spreadsheet without a consent popup.

#### Scenario: Authentication fails
- **WHEN** credential acquisition or spreadsheet access fails
- **THEN** the run fails with a redacted diagnostic identifying the stage and no bearer token or private credential content.

### Requirement: Per-run native table isolation

Each live run SHALL create uniquely identified worksheets and typed native tables inside an explicitly designated disposable spreadsheet. Setup SHALL seed deterministic data and retain exact resource IDs for teardown. Concurrent runs MUST use distinct resources and MUST NOT edit other runs or pre-existing unrelated resources.

#### Scenario: Two concurrent runs
- **WHEN** two live runs target the same configured test spreadsheet
- **THEN** each provisions distinct tables and worksheets, verifies only its own data, and removes only its own resources.

#### Scenario: Failure partway through setup
- **WHEN** setup creates a worksheet but fails while creating or seeding its native tables
- **THEN** teardown still attempts removal of the worksheet identified by that run and reports the setup failure.

### Requirement: Real API contract observations

Live verification SHALL exercise deferred composition, native discovery and types, fresh reads, explicit metadata preparation, and supported insert/update/delete operations through the production transport. Assertions SHALL compare provider results with fixed expectations and independent raw API observations. A failed operation MUST NOT be converted into a passing retry of the whole scenario.

#### Scenario: Seeded reads and writes
- **WHEN** a run queries seeded tables, prepares metadata twice, inserts a keyed record, updates it, and logically deletes it
- **THEN** values, affected counts, metadata uniqueness, fresh query results, and raw cells match the defined expectations after each operation.

#### Scenario: Discovery and boundaries
- **WHEN** two native tables share a worksheet with typed columns, blanks, and neighboring sentinel cells
- **THEN** queries expose the correct table names and decoded values without including headers, neighboring cells, or another table's rows.

#### Scenario: Deferred composition
- **WHEN** the test composes a query before calling a terminal
- **THEN** no Sheets requests occur until the terminal and its result matches the seeded expectation.

### Requirement: Identity and cell preservation regressions

Live scenarios SHALL verify that row movement does not redirect metadata-addressed writes, missing targets never overwrite replacement rows, and logical deletions preserve neighboring tables. Formula reads and ordinary patches SHALL be checked against raw effective values and formula text; overwriting a detected formula MUST fail without mutation.

#### Scenario: Prepared row moves
- **WHEN** a raw API operation deletes a preceding sheet row after preparation and the provider updates the target identity
- **THEN** only the intended record changes at its new location and neighboring sentinel values remain intact.

#### Scenario: Prepared target disappears
- **WHEN** a prepared target row and its identity metadata are removed before a targeted write
- **THEN** the write reports the missing target and leaves the replacement row unchanged.

#### Scenario: Formula and neighboring table survive
- **WHEN** the provider updates an ordinary field, rejects a patch to its formula field, and logically deletes a record beside another table
- **THEN** raw API observations confirm formula preservation and no changes to the neighboring table or unrelated cells.

### Requirement: Bounded execution and recoverable cleanup

Setup polling, read retries, scenario timeouts, and teardown SHALL be bounded. A run SHALL attempt teardown on success and failure and fail if its resources cannot be removed. Interrupted-run leftovers SHALL be removable by a separate age-qualified cleanup command restricted to the configured test spreadsheet and recognized test-owned resources; mutation requests with uncertain results MUST NOT be blindly replayed.

#### Scenario: Metadata propagation exceeds the deadline
- **WHEN** newly created table metadata remains unavailable beyond the documented setup deadline
- **THEN** the run fails naming the setup stage and resources and attempts teardown without restarting mutations.

#### Scenario: Scenario and teardown both fail
- **WHEN** an assertion fails and subsequent teardown also fails
- **THEN** the run reports both failures, exits nonzero, and lists safe resource identifiers for cleanup without masking the original failure.

#### Scenario: Cleanup of an interrupted run
- **WHEN** the operator invokes cleanup for test-owned resources older than the documented threshold
- **THEN** only matching expired resources are removed, while active runs and unrelated worksheets remain untouched.

### Requirement: Separate CI execution and documented setup

The project SHALL supply separate credential-free browser and credential-dependent live CI jobs and reproducible local commands. Live CI SHALL run only from trusted code on manual or scheduled triggers and SHALL fail on missing configuration. Documentation SHALL explain external setup, command outcomes, cleanup, and the remaining manual Google login check without changing publication status.

#### Scenario: Contributor runs tests without Google access
- **WHEN** a contributor runs ordinary tests and the automated browser command
- **THEN** both run without Google access and report exactly which coverage is mocked and which live coverage was skipped.

#### Scenario: Trusted live CI lacks its spreadsheet setting
- **WHEN** an explicitly triggered live job lacks required configuration
- **THEN** the job fails rather than reporting success or silently skipping live verification.
