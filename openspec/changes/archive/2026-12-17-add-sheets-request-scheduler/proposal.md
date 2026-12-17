# Proposal

## Why

Sheets currently batches selected writes and retries some reads briefly, but sustained quota exhaustion still rejects operations and nested retry layers can multiply traffic. A shared request scheduler can defer work until configured capacity is available while preserving promises, atomic batches, and durable recovery semantics.

## What Changes

- Add an optional Sheets request-scheduling entry shared by direct transport, coordination clients, and cache clients without importing their LINQ or server implementations.
- Introduce configurable read/write budgets, per-project and effective-principal keys, bounded concurrency and queue size, cancellation, deadlines, and observable queued/retrying state.
- Use one retry owner per network request with capped exponential backoff, jitter, structured quota classification, and server retry-delay hints.
- Consolidate compatible low-level reads and existing operation-local writes into native batches while preserving freshness, ordering, per-caller results, and transaction boundaries.
- Integrate coordinated server admission and shared budget storage before business lock acquisition, with deferred responses for synchronous Apps Script execution instead of sleeping while holding a write lock.
- Preserve exact durable request IDs and payloads during safe replay. Surface uncertain or partially applied operations for receipt recovery/reconciliation rather than blindly retrying them.
- Add deterministic quota/concurrency tests, native browser cancellation/recovery coverage, transport-only import checks, and docs-site guidance.
- Update order.md to prioritize this Sheets follow-up before independent planned work while preserving completed entries.

## Capabilities

### New Capabilities

- `sheets-request-scheduling`: Quota-aware dispatch, promise lifecycle, bounded retries, batching compatibility, and client/server coordination.

### Modified Capabilities

- `provider-google-sheets`: Add scheduled transport integration and a single retry-owner contract.
- `sheets-write-coordination`: Add pre-lock budget admission, deferred quota outcomes, and no-wait critical-section behavior.
- `sheets-cache-sync`: Add quota deferral preserving durable push identities and reconciliation semantics.

## Impact

Optional google-sheets/scheduling entry, auth-browser transport and structured errors, discovery/source retry ownership, coordination/cache client and server hooks, deployable synchronous Apps Script assets, shared-admission storage seam, package export/type checks, fixtures, and docs-site. Reuse existing provider-entrypoints and durable-client-batches contracts. Defaults are configurable and local scheduling promises capacity only for participating requests, since other consumers can share Google quotas.
