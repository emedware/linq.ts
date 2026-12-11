# Proposal

## Why

IndexedDB tests currently run with fake-indexeddb. A small credential-free browser application should prove actual browser persistence and provide a practical provider example before release.

## What Changes

- Add a workspace-excluded Vite/TypeScript inventory fixture installed from packed core/idb artifacts.
- Expose filtering, sorting, paging, grouping and CRUD over native IndexedDB with persistent reload behavior and explicit reset.
- Add automated Chromium checks against the production build and document local use and browser setup; integrate with release verification when available.

## Capabilities

### New Capabilities

- `idb-browser-fixture`: Add a workspace-excluded Vite/TypeScript inventory fixture installed from packed core/idb artifacts.

### Modified Capabilities

None. Existing behavior contracts remain unchanged; these capabilities define externally runnable verification and dogfood workflows.

## Impact

fixtures/idb-browser, browser test tooling, provider examples, and docs-site navigation/content. The IDB package remains private; local packing does not authorize publication.

