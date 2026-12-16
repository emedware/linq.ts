# Proposal

## Why

A browser can close after submitting a remote batch but before receiving or durably applying its acknowledgement. Persisting the exact submission and its recovery state allows cached and other client-side operations to recover without silently duplicating effects or losing later local edits.

## What Changes

- Add an optional provider-neutral durable client batch module with an IndexedDB journal and an injectable transactional storage contract.
- Persist an immutable serialized submission, stable request ID, scope, reference cursor, local generations, and recovery state before any network send.
- Add conservative recovery, cross-tab ownership, explicit unresolved outcomes, and storage/version handling. Store credentials outside the journal.
- Integrate BrowserCachedStore so acknowledgement reconciles rows, ID mappings, pending generations, cursor, and journal completion in one native transaction.
- Add optional request-level replay capabilities to synchronization contracts and implement transactional batch receipts in the existing Knex server, alongside existing insertion receipts.
- Reference the journal and receipt contracts from Sheets coordination/cache, MongoDB/PostgREST cache, MySQL dialect, and auto-sync plans. Leave the in-progress entrypoint-separation change untouched.
- Update order.md with entrypoint separation first, then durable batches and Sheets prerequisites before Sheets push/pull. Keep independent work after the Sheets priority path.

## Capabilities

### New Capabilities

- `durable-client-batches`: Immutable persisted submissions, recovery lifecycle, transactional acknowledgement, storage injection, and cross-tab execution.

### Modified Capabilities

- `browser-cached-store`: Add durable submission preparation and atomic journal acknowledgement.
- `store-cache-sync`: Add optional replay capability and stable batch request/receipt semantics.

## Impact

Optional core/durable-batches contracts/state machine, idb/durable-batches storage, idb/cache integration, additive protocol validation and Knex/cache-server receipts, package/consumer checks, crash fixtures, and docs-site lifecycle guidance. This change depends on add-provider-entrypoint-separation and uses its final public entry layout. It introduces recovery infrastructure without implementing new Sheets or MongoDB/PostgREST adapters.
