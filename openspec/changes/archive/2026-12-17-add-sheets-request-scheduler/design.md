# Design

## Context

withReadBackoff in errors.ts currently uses four attempts, a 150 ms base, and a 2 s cap without jitter. source.ts and discovery.ts wrap reads, while auth-browser.ts wraps its own fetch reads too. This can multiply retries. updateByMetadata already uses a native values batch. Coordinated mutation planners combine business writes and receipts in one native batch. cache.ts and coordination.ts expose retryable or indeterminate outcomes but have no shared quota queue. Both async server handlers and synchronous Apps Script handlers acquire script locks around preflight and mutation.

See proposal.md and delta specs for intended behavior. Existing provider-entrypoints and durable-client-batches constrain packaging and replay. Google Sheets API quota defaults currently distinguish reads/writes, project scope, and user-per-project scope. Apps Script also has independent runtime and service quotas.

## Goals / Non-Goals

Smooth participating request traffic, keep promises pending during bounded waits, and retry only according to mutation safety. Preserve native transaction and durable submission boundaries. Local scheduler state covers its configured authority, and external applications can still consume the same Google quota. The module does not claim global visibility into Google's usage.

## Decisions

### Entry points and reusable policy

Add google-sheets/scheduling as an optional browser-compatible entry containing scheduler contracts, in-memory admission, request classification, timers, and diagnostics. Server admission adapters are exported only from coordination-server or cache-server. The shared policy must also compile into the synchronous Apps Script bundle without Node globals. Direct LINQ and push/pull clients can inject one scheduler without importing each other. Low-level transport implementations own actual dispatch. A built-in fetch transport creates a scheduler by default or accepts an explicitly supplied instance. Custom transports can opt into a wrapper whose ownership is explicit.

The initial API shape is createSheetsRequestScheduler(options), with schedule(operation, context) and a synchronous tryReserve counterpart for server handlers. Operation context declares request kind, quota keys, spreadsheet, deadline, cancellation, and replay safety. Export names remain proposed. Each actual Google request, including discovery, receipt storage, and status reporting, consumes admission. Coordinator RPC calls are not themselves counted as Google API calls by the browser. The endpoint accounts for its underlying Google traffic.

### Quota keys and limits

Use distinct read and write ledgers, each enforcing configured project and effective-principal windows together. The host supplies stable nonsecret project/principal keys. A script running as its owner shares that owner's quota across application POVs. A browser token refresh retains the configured principal identity. Never derive keys from access-token bytes. If keys are omitted, use a conservative scheduler-instance scope and document that separate instances cannot coordinate automatically.

Implement a sliding dispatch window with configurable limits and pacing. Initial conservative policy uses 55 requests per minute per principal and 275 per project for each request class, with configurable per-spreadsheet concurrency of one and bounded queue length. These are policy headroom defaults, not representations of real remaining Google quota. The actual configured Google allocation can differ. Track every attempted dispatch conservatively. Refund only undispatched reservations, never guessed server rejections.

Within one runtime, explicitly shared instances coordinate multiple providers. Cross-tab coordination can use an injected shared admission backend or a service-worker/host authority, but the default in-memory browser limiter is per instance. The supplied server backend shares reservations across Apps Script invocations, with bounded persistent ledger state and short atomic reservation updates. Cross-deployment coordination requires an injected common backend and is documented explicitly.

### Promise lifecycle, fairness, and cancellation

Each enqueued caller gets a promise and optional status subscription. FIFO ordering applies within each ready quota scope, with round-robin eligibility across scopes so an exhausted read scope does not block unrelated work. Default maximum queue length is 1,000 and default elapsed deadline is 120 s, both configurable. Reject queue overflow and impossible reservations before dispatch.

Queue waiting, backoff, lock waiting, and network time consume the overall deadline. Abort before dispatch removes that caller and any unneeded reservation. Abort after dispatch cancels local waiting where supported while preserving an uncertain write in its durable journal. Tokens are obtained at dispatch rather than while waiting. A completed promise is never fulfilled merely because admission was granted. It resolves only when the operation result is available, or rejects with a typed terminal outcome.

An ordinary RAM queue is not a durable queue. Journaled mutations retain existing IndexedDB recovery state across shutdown. Safe reads may be reissued by the application after reload. Durable recovery does not erase the distinction between the ended browser promise and a newly created recovery attempt.

### Retry ownership and classification

One request context identifies whether transport or an injected wrapper owns scheduling. Propagate that ownership through provider helpers so discovery/source do not wrap an already-scheduled request with a second retry loop. Retain the public withReadBackoff helper for compatibility, but use one-attempt inner calls for scheduled transports. Treat third-party injected transports as opaque and document how to disable their independent retry owner.

Preserve HTTP status, structured Google reason, and Retry-After metadata in contextual errors without credentials. A 403 permission error terminates, while a structured rate-limit reason can be treated as quota. A generic message containing quota is insufficient to declare an entire multi-step write uncommitted. Read/network retries are safe according to operation type. Writes retry only if rejection establishes no mutation for that attempt and no earlier step applied, or a negotiated request receipt protects the exact replay.

Proposed defaults use eight total attempts, a 1 s base, a 32 s exponential cap, randomized additive jitter, and the 120 s overall deadline. A valid Retry-After delta or HTTP date is a lower bound on eligibility and can exceed the exponential cap. If it exceeds the remaining deadline, reject at the deadline without dispatch. Cool down the affected quota scope so other queued callers do not immediately recreate the same burst. A new explicit recovery attempt may use a new local deadline while preserving the original durable envelope and request ID.

### Compatible batching

Retain operation-local native write batching. The scheduler does not merge separate pushes or independently submitted mutation receipts. Requests inside a prevalidated atomic operation may be combined within its existing planner, preserving validation and ordering.

Add bounded native multi-range read batching for compatible same-spreadsheet, same-principal, same-rendering options in the same queued dispatch turn. Demultiplex per-range responses and preserve contextual errors. Never combine across a write-order barrier or a caller-declared freshness boundary. Identical read coalescing applies only while queued together, without retaining a result cache after completion. A cancelled waiter leaves other waiters active. A failed native batch is one attempted request and safe-read retries use the same common owner. Enforce payload/range limits before batching and otherwise dispatch individually. No assumption of multi-request snapshot isolation follows from grouping.

### Server admission and write locks

Async endpoints may wait for admission before taking their business lock. They reserve a conservative configured request budget for the operation kind, including preflight, commit, receipt, and result capture, then validate actual calls against that reservation. Reacquire or revise reservations only outside the business critical section. If a call needs capacity beyond the reservation, stop before additional effects, release the lock, and return a bounded deferral or indeterminate result based on what has already happened.

Synchronous Apps Script uses tryReserve with a shared ledger. Short admission-ledger updates may require the same script lock, but release it before any quota wait and before entering the operation's full critical section. It never sleeps through a minute quota window. Return a structured definite-uncommitted deferral carrying retryAfterMs and scope. Client scheduling keeps the original promise pending and retries within its original deadline. HTTP wrappers can also emit Retry-After. Clamp any deferral to the configured client limits.

Once an operation owns the write lock, scheduled low-level calls use nonwaiting admission. A safe read quota error exits the critical section and discards planned coordinates/validation. Retrying the whole operation rereads current state under ownership. Receipt-protected retry first checks its original request outcome. A failure after a possible business commit or partially applied metadata preparation is indeterminate and follows existing receipt/reconciliation semantics. Never release a lock, wait, then apply an old plan.

State the execution phase and commitment classification in internal errors and RPC responses. Quota deferral is distinct from lock-busy and uncertain results. Status-cell writes and diagnostic receipt lookups consume budgets too. Optional status updates may be omitted before they are dispatched when capacity is scarce, without altering business results. Scheduler bookkeeping uses host/Apps Script storage rather than recursively issuing Sheets calls for each admission.

### Client/server wiring

Direct REST reads/writes use the scheduling transport. Coordination and cache browser clients schedule endpoint-level retries and honor server deferral hints, while the endpoint alone accounts for its Google API usage. Their policy context shares a deadline and ensures no outer retry loop multiplies attempts. Automatic cache synchronization, when implemented, treats the scheduler as the owner of the current attempt and starts a later lifecycle attempt only after terminal rejection. No changes to the immutable cursor or payload are made during deferral.

## Risks / Trade-offs

- External consumers share quota. Retain reactive 429 handling even with proactive budgets.
- Server operation costs vary with table counts and companion layout. Validate reservation bounds, count every actual call, and defer safely when the bound is insufficient.
- Apps Script storage and execution have independent quotas. Keep ledger updates bounded, expose runtime-specific configuration, and return deferral rather than accumulating long-running invocations.
- Compatible read batching can accidentally change freshness. Place explicit operation barriers and prove ordering behavior with tests.
- Deadlines can end before remote mutation resolves. Preserve durable uncertain outcomes and describe caller cancellation as distinct from remote rollback.

## Migration Plan

Land after existing Sheets coordination/cache, durable batches, and entrypoint separation. Add the optional scheduling entry and transport configuration with documented defaults. Replace overlapping built-in retries with one owner, preserving public error fields and helper exports. Deploy server admission support before relying on structured deferrals, and keep clients compatible with legacy endpoints that provide no hints. Custom transports adopt wrappers explicitly. Update browser and Apps Script examples, docs-site, and packed consumer imports. Insert this change after completed Sheets work and before independent pending changes in order.md.

## References

Google Sheets quotas, native batch accounting, and backoff guidance. https://developers.google.com/workspace/sheets/api/limits

Apps Script runtime and service quotas. https://developers.google.com/apps-script/guides/services/quotas
