# Tasks

## 1. Scheduling contracts and policy

- [x] 1.1 Add optional google-sheets/scheduling contracts and exports for request classification, quota keys, deadlines, cancellation, status, and injected clock/timer/randomness. Verify browser ESM/CJS/types and provider-entrypoints isolation. Document the proposed defaults and scope of local versus shared scheduling.
- [x] 1.2 Implement read/write sliding admission windows with combined project/effective-principal limits, concurrency, bounded queues, and fair ready-scope selection. Verify virtual-clock exhaustion/refill, service-account sharing across POVs, queued cancellation, overflow before dispatch, and independent read/write eligibility.
- [x] 1.3 Implement promise lifecycle, deadline accounting, and observable queued/retrying/dispatched/settled state. Verify one result per caller, token acquisition at dispatch, abort before/after dispatch, and no secret-bearing diagnostics. Document how callers observe delay and cancellation.

## 2. Retry ownership and native transport integration

- [x] 2.1 Preserve structured HTTP status, Google quota reasons, and Retry-After metadata in errors. Verify 403 permission versus rate-limit classification, 429, transient read failures, malformed hints, date/delta hints, and credential redaction.
- [x] 2.2 Implement one capped exponential-backoff owner with jitter, shared-scope cooldown, attempt limits, and overall deadlines. Verify deterministic wait bounds, every retry consumes admission, server hints never cause early dispatch, and permanent failures terminate.
- [x] 2.3 Integrate built-in fetch transport scheduling for discovery, grid reads, metadata lifecycle, and writes. Remove overlapping retries from scheduled source/discovery calls while retaining public withReadBackoff compatibility and explicit custom-transport wrapping. Verify one logical read has one attempt limit through the actual provider entry points.
- [x] 2.4 Add outcome-aware write retry and durable replay context. Verify definite-uncommitted rejection can retry, lost append responses never duplicate unprotected effects, partial operations remain indeterminate, and receipt-based replay preserves exact IDs, payloads, and cursors. Document the custom transport retry-owner contract.

## 3. Compatible batching

- [x] 3.1 Add queued multi-range native read batching and identical-read coalescing for matching authorization/spreadsheet/rendering scopes. Verify native request counts, per-caller result/error mapping, batch payload limits, cancelled waiters, and independent fallback dispatch.
- [x] 3.2 Preserve operation barriers, freshness boundaries, formulas, and atomic write submissions through batching and scheduling. Verify reads across a write are not coalesced, independent pushes remain separate, and existing operation-local write batches count once per native call. Document these batching boundaries.

## 4. Coordinated server admission

- [x] 4.1 Add an injectable shared admission store and Apps Script-compatible bounded ledger adapter, using effective execution-account/project keys. Verify concurrent invocations reserve capacity atomically, bookkeeping avoids recursive Sheets requests, and abandoned reservations expire conservatively. Document single-deployment and external-consumer limitations.
- [x] 4.2 Implement operation-level admission/reservations before business locking and nonwaiting low-level checks under ownership. Verify all real Google calls are accounted for, insufficient reservations never sleep under the lock, and deferred preflight discards stale plans and revalidates on re-entry.
- [x] 4.3 Extend synchronous handlers/deployment assets with structured quota deferral and retry delay, distinct from busy/indeterminate responses. Verify exhausted capacity returns within runtime limits, lock release on all paths, and no partial mutation is falsely labelled definitely uncommitted.
- [x] 4.4 Wire coordination/cache clients to bounded server deferrals under one deadline/retry policy. Verify legacy endpoint compatibility, immutable journal preservation, receipt-lookup budgeting, lost acknowledgement recovery, and acknowledged cursor/pending edits unchanged during deferral. Document async and synchronous runtime behavior.

## 5. End-to-end behavior and docs

- [x] 5.1 Add fake-clock quota scenarios through direct LINQ, coordinated verbs/lq, and push/pull transports. Verify scheduled promises resolve after virtual quota availability and nested transport/provider wrappers cannot multiply attempts.
- [x] 5.2 Extend native browser fixtures for queued abort, two clients sharing an explicitly configured scheduler, server deferral, and journal recovery after close/reopen. Verify actual runtime entry isolation and preserve RAM-only conflict candidate behavior.
- [x] 5.3 Add opt-in live Sheets/script checks for transport wiring and native batching using designated disposable fixtures, without intentionally exhausting shared quota. Verify existing live-test fences and report actual environment skips. Use deterministic fakes for quota exhaustion assertions.
- [x] 5.4 Update apps/docs-site and READMEs with quota scope, defaults, scheduler injection, promise/deadline examples, status diagnostics, server admission deployment, Retry-After handling, and safe write replay. Verify executable snippets, routes, search, and transport-only browser examples.

## 6. Final verification

- [x] 6.1 Run build/typecheck, focused scheduling and existing Sheets/cache/durable suites, packed ESM/CJS/type checks, and native browser verification. Verify each new spec scenario and record live-environment coverage separately.
- [x] 6.2 Run non-mutating Biome check, pnpm check, docs-site checks/build, and openspec validate add-sheets-request-scheduler --strict. Verify all documented APIs match the implementation and order.md places this Sheets follow-up before independent pending work.
