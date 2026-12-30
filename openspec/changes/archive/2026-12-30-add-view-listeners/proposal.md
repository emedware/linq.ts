# Proposal

## Why

Consumers need to know whether a composed query changed since their own last read. A write can bypass linq.ts, and even a reported write can leave a filtered or projected result identical.

## What Changes

- Finish composition with `watch(view)`. The resulting client-side `ObservedQuery` exposes the five existing collection materializers and observation methods. It creates no database view.
- Provide a cheap dirty hint, exact result checks, event-driven subscriptions and keyed differences.
- Publish committed memory and browser cached-store changes. Accept provider or host events for external writes and expose coverage so callers can tell when events may be missed.
- Keep ordinary arrays untouched. Allow explicit invalidation and fresh reads even without an event.
- Exclude periodic polling, new database transports, durable event history and incremental query execution.

## Capabilities

### New Capabilities

- `view-observation` covers independent listeners, source notifications, snapshot comparison and keyed changes.

### Modified Capabilities

None.

## Impact

Add an optional core entry point, dependency tracking for memory queries and data notifications in @linq.ts/idb. Preserve existing query interfaces, feature imports and cache sync policy. Exact observers pay for query execution and snapshot storage. Document coverage and costs in the docs site.
