# Design

## Context

The Sheets cache server stores accepted results alongside business writes. Its maintenance path can prune receipts without changing cursor retention. The coordinator has a separate receipt path, and the durable executor can recover through lookup independently of replay.

## Goals / Non-Goals

Preserve safe recovery through retention and restarts, keep quota accounting scoped to each invocation, and isolate auto-sync retries across POV changes. Existing provider entrypoints and the participating-writer isolation model stay in scope as compatibility constraints.

## Decisions

1. Give replay eligibility its own retention boundary. Preserve valid receipts and return their original result. Publish a durable rejection boundary atomically with reclaiming the last evidence needed for deduplication. Use the same rule for creation receipts when an insert can rely on those receipts independently. If cleanup exceeds native batch limits, publish a conservative rejection boundary before deleting evidence in chunks. Cursor movement alone cannot establish replay eligibility. Legacy submissions can dispatch once without negotiation. After an uncertain legacy dispatch the client requires reconciliation because the endpoint cannot distinguish an old retry from a fresh write.
2. Keep uncertain submissions lookup-eligible while a supported outcome service can resolve them. Treat temporary failure as recoverable. Distinguish a verified result, temporary uncertainty and a terminal expiry or scope rejection. Keep the existing transactional acknowledgement boundary.
3. Validate coordinator lookup with the same identity, fingerprint and scope checks used for replay. Check envelope/payload identity before journaling. Use server-side expiry and a namespace resolved from the authenticated host context. Coordinator recovery uses outcome lookup because maintenance can remove the evidence that would make redispatch safe. Legacy outcomes lacking enough evidence require explicit reconciliation.
4. Pass reservations through the cache server operation context. Reserve read and write capacity under shared admission before taking the business lock. Charge actual attempts by kind and release unused capacity on exit. Quota deferrals after preflight discard the plan and repeat fresh reads on re-entry. Keep uncertainty once a business write may have run.
5. Associate auto-sync timers and completion handling with the run's partition and leadership generation. Allow already-dispatched work to settle against its original partition. Return deadline exhaustion immediately when the scheduler knows it cannot dispatch another permitted attempt. Preserve any uncertainty from earlier write attempts.

## Risks / Trade-offs

Conservative replay invalidation can require reconciliation for requests whose original effects are unknown. Preserve valid receipts where possible and keep unresolved journals available for explicit reconciliation. Mixed-quota reservations can temporarily reduce concurrency, so return unused capacity promptly.

## Migration Plan

Deploy server-side replay guards before enabling updated client recovery. Treat legacy requests with unverifiable replay eligibility as reconciliation-required. Keep persisted envelopes readable with their existing identities and payloads. A rollback must retain the rejection boundary where receipt evidence has already been reclaimed.
