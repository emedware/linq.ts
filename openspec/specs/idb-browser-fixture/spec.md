# idb-browser-fixture Specification

## Purpose

Provides a credential-free browser example and automated proof that the IndexedDB provider works with native browser storage.

## Requirements

### Requirement: Independent packed browser consumer

The browser fixture SHALL install freshly packed core and IDB packages outside workspace resolution and run without backend services, credentials or IndexedDB polyfills. Local packing SHALL NOT change package publication visibility.

#### Scenario: Clean browser build
- **WHEN** the documented refresh command runs from the repository root
- **THEN** the fixture installs packed dependencies without workspace links and produces a browser build using native IndexedDB.

### Requirement: Queryable inventory view

The app SHALL display deterministic inventory seed rows and provide filter, sort, page and category-group summary controls implemented through provider queries. Results SHALL include stable tie-breaking for paging and visible empty states.

#### Scenario: Filter and page
- **WHEN** the user applies a documented category filter, sorts by quantity with ID tie-breaking and changes pages
- **THEN** displayed rows and category counts match the fixed seed expectations and the filter resets paging to a valid first page.

#### Scenario: No matches
- **WHEN** the selected filter matches no inventory rows
- **THEN** the app shows an explicit empty state with no stale rows.

### Requirement: Persistent CRUD and deliberate reset

The app SHALL support insert, update and delete through the provider and preserve committed changes across reload. Seed initialization SHALL occur once per fixture database lifecycle; deleting all rows SHALL NOT trigger automatic reseeding. An explicit reset SHALL restore only the fixture's deterministic data.

#### Scenario: CRUD survives reload
- **WHEN** a user inserts an item, changes its quantity, deletes another item and reloads the same origin
- **THEN** the inserted and updated values remain, the deleted item remains absent, and no duplicate seed rows appear.

#### Scenario: Empty database persists
- **WHEN** a user deletes all items and reloads
- **THEN** the inventory remains empty until the user explicitly resets it.

#### Scenario: Reset
- **WHEN** the user activates the clearly labeled reset action
- **THEN** the original fixture seed is restored without modifying other databases on the origin.

### Requirement: Visible operation failures

Invalid input and failed storage operations SHALL produce a visible actionable error and SHALL NOT be reported as successful mutations.

#### Scenario: Duplicate item key
- **WHEN** an insert uses an existing item ID
- **THEN** an error is displayed and existing inventory rows remain unchanged.

### Requirement: Automated native browser verification

A documented browser-check command SHALL run against the production build in an isolated browser context with native IndexedDB, assert queries and persistent CRUD/reset/error behavior, and exit nonzero on failures. The command SHALL be usable by release verification.

#### Scenario: Repeatable browser run
- **WHEN** the browser checks run twice with the browser installed
- **THEN** both runs start from isolated fixture state and verify expected rows, reload persistence, empty database behavior, reset and duplicate-key failure.

#### Scenario: Missing browser prerequisites
- **WHEN** the browser-check command runs without its required browser binary
- **THEN** it fails with setup guidance rather than skipping checks or claiming success.
