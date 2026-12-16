# Proposal

## Why

Applications using the same spreadsheet need shared write coordination across ordinary CRUD and future cache pushes. A coordinating endpoint can serialize participating application operations while leaving human editing available with an explicit concurrency boundary.

## What Changes

- Add an optional Sheets coordination entry with a deployable Apps Script endpoint and injected authenticated client transport.
- Execute complete participating write operations under one server-owned script lock, including preflight reads, mutation, and result capture.
- Supply setup, bounded lock waits, contextual failures, and optional status-cell reporting of operation/session owner.
- Route opted-in CRUD and metadata preparation through the coordinator without requiring lock arguments in verbs or lq.
- Expose an atomic single-Sheets-batch execution primitive for the subsequent synchronization adapter.
- Document that human edits and direct API writers outside the coordinator can race. Status cells are advisory and application coordination covers participating endpoint writers.

## Capabilities

### New Capabilities

- `sheets-write-coordination`: Server-owned coordination, operation lifecycle, opted-in CRUD routing, batch capability, and optional status display.

### Modified Capabilities

None. Existing provider-google-sheets unsupported atomic-version/transaction behavior continues to apply to its ordinary transport.

## Impact

Optional packages/google-sheets coordination entry, deployable Apps Script assets, authenticated transport contracts, provider command routing, fake and explicitly opted-in live tests, package checks, and apps/docs-site setup guidance. This is the prerequisite for add-sheets-cache-adapter. Apps Script deployment is an explicit host action. Implementation code is outside this planning workflow.

## Entry-point conformance

This change SHALL conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md), proposed by add-provider-entrypoint-separation. Google-sheets/coordination owns browser-capable coordinator client/contracts. Google-sheets/coordinated-provider owns explicit direct-LINQ integration. Google-sheets/coordination-server owns script implementation, setup, trusted handlers, manifest, and deployment assets.

## Durable execution dependency

Depends on add-durable-client-batches and conforms to [durable-client-batches](../add-durable-client-batches/specs/durable-client-batches/spec.md). Opted-in durable Sheets operations use a stable batch request ID and durable terminal receipts. Receipt lookup and fingerprint validation run under the coordinator lock. Accepted business writes and receipts share one native Sheets batch. Standalone coordination setup provides a minimal receipt sheet. Multi-call shapes that cannot meet that boundary remain explicit reconciliation-required.
