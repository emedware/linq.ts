# sheets-browser-auth Specification

## Purpose

Lets a browser user log in with Google and obtain a `SheetsTransport` that instantiates `GoogleSheetsProvider`, without giving the core package any credential handling.

## Requirements

### Requirement: Browser Google login producing a provider transport

The library SHALL expose an independent browser entrypoint that performs Google OAuth (GIS token client) and returns an authenticated `SheetsTransport` usable to construct `GoogleSheetsProvider`. Core provider imports SHALL remain credential-free and usable without loading the browser entrypoint. Secrets (access tokens) SHALL live in memory only and never be written to persistent storage by the library.

#### Scenario: Login then instantiate provider

- **WHEN** a browser app completes the GIS token flow with the spreadsheets scope and builds the transport
- **THEN** `new GoogleSheetsProvider({ spreadsheetId }, transport)` succeeds and a terminal query reaches the Sheets API with a `Bearer` token.

#### Scenario: Core stays credential-free

- **WHEN** an app imports only the core package entry
- **THEN** no browser globals, GIS script, or token state are required or loaded.

#### Scenario: Expired token surfaces auth error

- **WHEN** the Sheets API rejects a request with 401/403
- **THEN** the provider reports an `AUTH` error with `no-retry` retryability and no credential material in the message.
