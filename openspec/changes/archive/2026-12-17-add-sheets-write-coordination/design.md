# Design

## Context

The existing Sheets provider discovers native tables, reads fresh snapshots, prepares row developer metadata, and implements table-local insert/update/logical-delete. Its injected SheetsTransport has several independent remote operations. runInsert currently appends and then attaches metadata separately. Wrapping individual transport requests would leave those operations interleaved. The existing provider-google-sheets spec explicitly limits conditional checking and transactions. See proposal.md for motivation.

## Goals / Non-Goals

Coordinate complete application operations through one shared endpoint, preserving native table and formula semantics. The coordination boundary covers callers of that endpoint. Human editing, formula recalculation, and independent API writers remain external concurrent activity.

## Decisions

### Authority and deployment

Ship google-sheets/coordination for client types/transport, google-sheets/coordinated-provider for the coordinator-backed store factory, and google-sheets/coordination-server for deployable Apps Script source, manifest, and installation instructions. Hosts own deployment and authenticated principal verification. One configured script deployment is the authority for a spreadsheet/store. Use LockService.getScriptLock with bounded tryLock and release in finally. A document lock is unavailable in web-app context, and a user lock allows different users to run concurrently. A script lock also serializes unrelated spreadsheets served by the same deployment, which is an acceptable initial trade-off.

The endpoint executes the whole critical section within one script invocation. There is no client-held lease or acquire/release API permitting later unguarded writes. Internal handlers pass a scoped execution context to reuse ownership. Fixed operation handlers validate allowlisted spreadsheet identities and tables. No arbitrary script or arbitrary Sheets request is accepted from a browser.

### CRUD integration

Opt-in provider roots route normalized commands through the endpoint. Parse supported predicates and patch expressions into validated serializable shared expression nodes on the client and evaluate them against fresh decoded rows inside the server critical section. Function source is never evaluated as code on the server. Unsupported expression nodes reject before mutation. Reuse shared schema, key, formula checks, and decoding behavior through server-compatible bundles where possible. Capture returning results under the same ownership.

Metadata preparation also executes in this scope. Existing direct transports remain available with their documented guarantees. The new path advertises coordination explicitly. Cache mode later registers mutation observers so ordinary CRUD updates synchronization state in the same batch. Until that integration is installed, CRUD exposes existing multi-call indeterminate outcomes without pretending to provide atomic rollback.

### Atomic execution seam

Provide a server-owned prepare/validate/commit pipeline. Resolve current coordinates from metadata under the critical section, validate expected identities and formula cells, then build one spreadsheets.batchUpdate request for all business cells, metadata, and optional companion changes. Registering new trusted server handlers is a deployment operation. Request limits and unsupported shapes reject before mutation. The cache adapter supplies its snapshot/receipt requests to this pipeline.

### Status and failure semantics

An optional configured status range outside business tables displays operation ID, session display name, server start time, and diagnostic expiry. It is advisory and never consulted to grant ownership. Clear only matching operation status during cleanup. Failure to clear a display does not leave a server lock held. Authenticated principal identity comes from the host, while displayed user text is validated and escaped.

Lock timeout is a pre-mutation busy result. A transport failure after a possible mutation returns an indeterminate outcome. Release ownership when execution ends, but do not claim remote cancellation from browser disconnect. Later cache receipts handle retryable insert recognition. Tokens and OAuth material stay in injected authentication and are redacted from errors.

## Risks / Trade-offs

- Apps Script quotas and execution limits bound batch sizes. Validate limits before committing and document supported sizes.
- Direct human edits can interleave with metadata reads and writes. State this boundary in capability discovery and tests.
- A single script lock reduces throughput. Allow distinct deployments for independent stores while requiring one authority for each shared store.
- The current TS runtime is not directly deployable to Apps Script. Build a server-compatible bundle and verify its generated assets in tests.

## Migration Plan

Publish optional entries and deployment assets. Hosts deploy and authorize the endpoint explicitly, run setup, and opt participating apps into coordinated roots. Verify all participating apps share the same authority. Rollback switches applications away from the coordinated mode after in-flight requests settle. Status cells are removed only by explicit setup/maintenance code.

## References

Google documents script lock scope and document-lock unavailability in web apps in its LockService reference. https://developers.google.com/apps-script/reference/lock/lock-service

Google documents atomic batch application and concurrent collaborator changes in spreadsheets.batchUpdate. https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate

## Import boundaries

Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md). Google-sheets/coordination owns browser-capable coordinator client/contracts. Google-sheets/coordinated-provider owns explicit direct-LINQ integration. Google-sheets/coordination-server owns script implementation, setup, trusted handlers, manifest, and deployment assets.

Verify packed ESM/CJS loading, declaration isolation, and browser module graphs. Browser client entries exclude remote LINQ implementations, query compilers, drivers, and server setup/assets. Driver-backed server entries may use their driver without depending on direct provider classes. Shared low-level transport code remains reusable. The shared separation change owns common boundary tooling and canonical Knex migration. This change owns its concrete entry implementation and checks.

## Durable submission integration

Use [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md) as the recovery contract. Opted-in durable Sheets operations use a stable batch request ID and durable terminal receipts. Receipt lookup and fingerprint validation run under the coordinator lock. Accepted business writes and receipts share one native Sheets batch. Standalone coordination setup provides a minimal receipt sheet. Multi-call shapes that cannot meet that boundary remain explicit reconciliation-required.

Freeze submitted operations before dispatch and preserve later edits separately. A deliberate revised operation gets a new ID after the earlier outcome is reconciled. Existing no-blind-retry rules continue to apply to unsupported or uncertain operations, while negotiated replay sends the unchanged journaled request. Expired receipts require explicit reconciliation.
