# Tasks

## 1. Sheets replay retention

- [x] 1.1 Couple replay rejection to receipt reclamation and cover idle-store expiry, interrupted maintenance, valid historical results, reclaimed update/delete receipts with multiple retained epochs, and lost acknowledgements from legacy submissions.
- [x] 1.2 Verify through the cache endpoint that retrying an expired generated-key insert leaves the row count unchanged after both batch and creation receipts are reclaimed.

## 2. Durable recovery and coordinated receipts

- [x] 2.1 Preserve outcome-only lookup after ambiguous dispatch and temporary lookup failure. Verify eventual acknowledgement without a second dispatch and retention after terminal expiry.
- [x] 2.2 Verify request ID agreement before journaling and validate receipt fingerprint, scope and expiry in both coordinator runtime paths. Test mismatched identities, cross-principal receipt access and a valid lost-acknowledgement recovery.

## 3. Sheets admission and deadlines

- [x] 3.1 Reserve and account for reads and writes independently in operation-local state. Cover exhaustion of either quota, refunds tied to their original reservation in both ledgers, and overlapping invocations with lock contention.
- [x] 3.2 Return a deadline-exhausted outcome when Retry-After leaves no permitted attempt. Verify immediate settlement with a fake clock and preservation of uncertain write state.

## 4. Auto-sync and integration

- [x] 4.1 Bind retry state to the active partition and leadership generation. Verify a late failure after a POV switch schedules no retry for the new partition.
- [x] 4.2 Run the core durable-batch, Sheets cache/coordination/scheduling and IndexedDB auto-sync suites together. Run packed consumer checks for the existing client and server entries.
