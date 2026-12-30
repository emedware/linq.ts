# @linq.ts/postgrest changelog

## 0.1.1 (unreleased)

- Initial public release of the read-only PostgREST provider. Compose filters, ordering and projections before sending a request. Inspect a query with `toRequestPlan()` without fetching rows.
- Read pages using HTTP ranges and `Content-Range`. Async iteration stops requesting pages when the consumer exits early.
- Supply a custom fetch implementation, per-execution headers and an abort signal. Unsupported expressions, request failures and pagination errors have distinct error types.
