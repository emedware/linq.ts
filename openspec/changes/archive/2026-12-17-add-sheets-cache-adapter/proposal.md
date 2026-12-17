# Proposal

## Why

Sheets-backed applications need offline local LINQ tables even when their remote interface offers only push/pull. A coordinated snapshot-based adapter can detect changes between application synchronizations and expose them through the existing browser cache protocol.

## What Changes

- Add an optional Sheets cache transport depending on add-sheets-write-coordination, with explicit setup and maintenance operations.
- Persist server snapshots, opaque cursor generations, deletion tombstones, and creationRequestId receipts in reserved companion sheets.
- Reconcile current native tables against the last stored snapshot during every pull, push, and coordinated CRUD operation. Human edits are discovered at observation time.
- Provide whole-batch conflict refusal and accepted desired-state no-ops among participating applications. Commit accepted business mutations and synchronization metadata in one Sheets batchUpdate.
- Support stable supplied keys, declared foreign keys, optional configured positive numeric key allocation with negative local-ID remapping, and durable insertion retry recognition.
- Expose explicit participating-app consistency metadata and document the residual human-edit race. Integrate the browser cache only after it accepts that mode explicitly.
- Add snapshot pagination, retention/maintenance, reset-required recovery, deployment examples, and live opt-in checks.

## Capabilities

### New Capabilities

- `sheets-cache-sync`: Snapshot-based pull/push over coordinated native tables with durable receipts and an explicit human-edit boundary.

### Modified Capabilities

None. Shared store-cache-sync guarantees apply within the participating writer boundary. External human edits have observation-based semantics described by this capability. Any shared capability type extension is additive and must reconcile with the planned MongoDB capability fields.

## Impact

Optional packages/google-sheets cache entry and coordinator server handlers, companion-sheet schema, additive shared consistency metadata and browser-cache opt-in, fake/native-browser/opt-in live tests, package exports, and apps/docs-site guidance. No remote LINQ provider is required by the cache transport. Existing business tables keep their columns and formulas.

## Entry-point conformance

This change SHALL conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md), proposed by add-provider-entrypoint-separation. Google-sheets/cache owns browser push/pull transport. Google-sheets/cache-server owns companion setup, maintenance, trusted handlers, and server assets. It uses coordination client/contracts without importing the coordinated LINQ provider.

## Durable execution dependency

Depends on add-durable-client-batches and conforms to [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md). Use the cache journal supplied by add-durable-client-batches. Keep whole-batch terminal receipts alongside per-insert creation receipts, with accepted mutations and receipts in the same Sheets batch. The shared coordinator owns receipt lookup and replay validity, avoiding duplicate receipt authorities.
