# Spec Delta

## ADDED Requirements

### Requirement: Credential-free packed browser automation

The fixture SHALL provide an automated Chromium check of its production build installed from fresh tarballs. The harness SHALL control GIS and Sheets HTTP responses without contacting Google, while exercising the shipped authentication, transport, provider, and UI code. The normal browser app SHALL retain real Google login; test controls MUST NOT be included as credential bypasses in production code.

#### Scenario: Login query and writes without Google access
- **WHEN** the automated browser check runs from a clean packed fixture install
- **THEN** it completes login with a synthetic token, discovers typed tables, queries rows, prepares metadata, inserts, updates, and deletes with fixed UI and request assertions and no external Google requests.

#### Scenario: Browser exercises transport rather than a replacement provider
- **WHEN** the harness supplies controlled API responses
- **THEN** requests pass through the shipped provider and authenticated HTTP transport, including bearer headers and metadata-addressed operations.

### Requirement: Browser authentication and error regression checks

Automated browser checks SHALL cover logout and rejected authentication, formula-overwrite, and uncertain-append outcomes. They SHALL assert visible contextual errors, no credential persistence or exposure, and no blind append retry. Actual account login and consent SHALL remain a documented manual check distinct from automated coverage.

#### Scenario: Authentication expires and user logs out
- **WHEN** a Sheets request is rejected as unauthorized and the user logs out
- **THEN** the UI reports the authentication error without a token, clears in-memory login state, and requires login again without writing credentials to browser storage.

#### Scenario: Formula patch rejected
- **WHEN** the user attempts to update a detected formula cell
- **THEN** the UI shows the formula-preservation error and the recorded API requests contain no write replacing that formula.

#### Scenario: Append response is uncertain
- **WHEN** the controlled API simulates an append whose result cannot be determined
- **THEN** the UI reports an indeterminate outcome and the request trace contains a single append attempt.

#### Scenario: Real login remains available
- **WHEN** a developer starts the normal fixture and follows its manual checklist
- **THEN** it uses the real GIS login flow and real Sheets API rather than harness mocks.

### Requirement: Actionable browser check failures

The browser command SHALL exit nonzero when Chromium is unavailable, fixture building fails, assertions fail, or unexpected external requests occur. Diagnostics SHALL identify the failed step and preserve token-free browser errors and request summaries; startup and scenario waits SHALL have finite deadlines.

#### Scenario: Missing browser
- **WHEN** the browser command cannot find a usable Chromium executable
- **THEN** it fails with installation or executable-path guidance rather than skipping coverage.

#### Scenario: Unexpected request to Google
- **WHEN** the automated fixture attempts an external Google request outside the controlled endpoints
- **THEN** the harness blocks it and fails naming the unexpected endpoint without credential-bearing headers or URL values.
