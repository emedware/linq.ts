# Proposal

## Why

Sheets synchronization can repeat an expired mutation after receipt cleanup, and durable recovery can abandon a usable lookup or accept a receipt for a different submission. Shared quota state and delayed auto-sync retries also allow one operation to affect another.

## What Changes

- Preserve replay safety through receipt reclamation and validate coordinator outcomes against the original submission.
- Keep outcome-only recovery available after ambiguous dispatch failures.
- Enforce independent read and write reservations with operation-local accounting.
- Bind automatic retry state to its originating partition and define early termination when a retry cannot fit within the deadline.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `store-cache-sync` — Safe reclamation of expired replay records.
- `durable-client-batches` — Recovery through outcome lookup without replay.
- `sheets-write-coordination` — Request-bound receipt validation.
- `sheets-request-scheduling` — Independent reservations and explicit deadline exhaustion.
- `browser-cache-auto-sync` — Partition-bound retry completion and timers.

## Impact

Affects the core durable executor, Sheets cache and coordinator endpoints, Sheets scheduler, and IndexedDB auto-sync. Existing public entrypoints are preserved. Recovery of older submissions remains available where their identity and outcome can be verified.
