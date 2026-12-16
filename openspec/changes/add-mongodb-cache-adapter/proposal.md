# Proposal

## Why

Browser cached stores need a MongoDB-backed synchronization server with both directions. `MongoProvider` is read-only, but the cache adapter does not need LINQ write roots: like the Knex adapter it can write through the driver directly inside sessions/transactions, with companion metadata and creation receipts committed atomically. Sequencing a writable provider first would delay cache sync for a separate LINQ-surface concern.

## What Changes

- Add an optional `@linq.ts/mongodb/cache-server` entry implementing the full `CacheSyncTransport` contract (`describe`, paginated bootstrap pull, incremental pull, conditional push) over caller-owned MongoDB handles, reusing Knex companion-metadata/clock conventions where Mongo semantics allow.
- Incremental capture uses change streams when the deployment supports them (replica set); without them the adapter advertises snapshot-only pull and rejects incremental cursors explicitly rather than fabricating a boundary.
- Push runs in a multi-document transaction on transaction-capable topologies (replica set/sharded): whole-batch conflict validation, desired-state no-ops, `creationRequestId` receipts with fingerprint checks, generated-key/FK remapping, and companion updates commit or abort together. On standalone topologies `describe()` advertises `push: false` and push rejects explicitly before any mutation (whole-batch atomicity cannot be honored there).
- `describe()` SHALL advertise pull/push/incremental/pagination capabilities so clients and auto-sync never discover topology limits late.
- Add callable setup/maintenance operations: companion collections + indexes, capability probe (transactions/change-stream support), retention floor handling for expired cursors, explicit refusal before advertising cacheability when prerequisites are missing.
- Add typed serialization boundaries for BSON values on the wire (ObjectId/Date/Long/Decimal128) aligned with existing Mongo codecs, plus fake-driver and live-server tests and docs-site guidance.

Out of scope: writable `MongoProvider` LINQ roots (separate `add-mongodb-writable-provider` change, independent of this adapter), provider-level transaction API for applications, encryption, partial/selective caching.

## Capabilities

### New Capabilities

- `mongodb-cache-tracking`: MongoDB companion metadata, setup/capability probe, bidirectional synchronization server (transactional push where topology allows, explicit push refusal where it does not), retention/maintenance.

### Modified Capabilities

- `store-cache-sync`: `describe()` SHALL advertise per-transport pull/push capabilities via optional additive fields so capability-limited adapters are discoverable without breaking existing Knex adapters.

## Impact

New optional entry in `packages/mongodb` (`src/cache-*`, `package.json` `./cache-server` export, README), structural driver surface extension in `mongo-types` (find/change-stream/session-lite as needed, keeping `MongoProvider` read-only), `packages/mongodb/tests/*` (fake + live, live gated like PG cache tests), and docs-site MongoDB pages/nav/search. No changes to Knex adapters or the wire shapes beyond additive describe fields in `@linq.ts/core/cache-sync`.

## Entry-point conformance

This change SHALL conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md), proposed by add-provider-entrypoint-separation. MongoDB/cache-server owns driver-backed synchronization, setup, handlers, and maintenance. Browser consumers use core/cache-http. Shared driver/type leaves remain independent of MongoProvider.

## Durable execution dependency

Depends on add-durable-client-batches and conforms to [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md). Advertise replay capability only on topologies where accepted business writes and request receipts share one multi-document transaction. Retain original terminal outcomes and reject expired replay epochs. Standalone or unsupported deployments remain explicit reconciliation-required.
