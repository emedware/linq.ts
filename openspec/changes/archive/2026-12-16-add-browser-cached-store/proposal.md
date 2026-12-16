# Proposal

## Why

Browser applications need durable local tables, incremental remote refresh, and offline writes with explicit conflict resolution. A store-level cache can retain synchronization state transparently while applications continue using ordinary verbs and lq writes.

## What Changes

- Add an optional browser cached-store module backed by IndexedDB, partitioned by a UI-selected PointOfView (POV), with a shared cache across tabs.
- Cache complete tables exposed to that POV and provide explicit pull, push, sync, and conflict resolution operations.
- Add a generic remote synchronization contract with opaque server cursors, whole-batch acceptance/refusal, conditional writes, generated-ID remapping, and retry recognition.
- Add callable Knex setup and maintenance operations, initially for SQLite and PostgreSQL, installing companion metadata and insert/update/delete triggers without changing business-table columns.
- Keep candidate cursors and conflicting remote values in RAM until explicit resolution and durable reconciliation. Persist acknowledged cursors with IndexedDB state atomically.
- Support offline inserts with negative temporary numeric IDs and transactional primary/foreign-key remapping, with creationRequestId retained in companion metadata.
- Support configurable server retention, expired-cursor recovery, schema-triggered complete re-download, and documentation. Record automatic synchronization on reconnect as a future module.

## Capabilities

### New Capabilities

- `browser-cached-store`: Local table execution, durable pending writes, POV isolation, cross-tab coordination, and explicit reconciliation.
- `store-cache-sync`: Generic store synchronization protocol, opaque cursors, atomic batches, conflicts, retries, identity mapping, and recovery.
- `knex-cache-tracking`: SQL companion metadata, trigger installation, transactional synchronization adapter, and maintenance.

### Modified Capabilities

- `provider-indexeddb`: Add shared native transaction execution across declared object stores for cache rows and metadata.

## Impact

Optional core synchronization contracts, optional browser cache and Knex server entries, IndexedDB native transaction plumbing, package exports and release checks, a runnable HTTP transport example, browser fixtures, provider integration tests, and apps/docs-site guides. No dependency on the shelved versioned-CUD or abandoned EFL work. MongoDB and other server adapters can implement the contract in follow-up changes. Exact API names remain proposed design choices.
