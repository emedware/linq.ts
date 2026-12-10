# Design

## Context

Core exposes QueryProvider/Queryable, DbValue expression parsing, scalar binding snapshots, materializers, and the optional join resolver. Knex uses mutable builder clones internally; Sheets and IDB use deferred pipelines with local evaluation. Neither model is an HTTP query compiler. See proposal.md for motivation and specs/provider-postgrest/spec.md for the contract.

## Goals / Non-Goals

**Goals:** Browser-safe HTTP compilation, complete paged reads, explicit query limits, injected credentials, and no hidden local evaluation.

**Non-Goals:** Relationship embedding, arbitrary joins, RPC endpoints, server aggregates beyond exact count, writes, transactions, SDK-specific authentication, or a generic REST adapter.

## Decisions

1. Add a private workspace package exporting PostgrestProvider with from(resource), empty, and explicit unsupported range/repeat methods. Accept base URL, injected fetch, per-execution header supplier, page size, resource schemas with unique pagination keys, and abort signal. Keep authentication outside query objects. Prefer direct fetch over a Supabase-specific SDK so standalone PostgREST endpoints work without another client abstraction.
2. Store an immutable HTTP query model and parse lambdas through core with captured bindings. Compile only column-to-scalar comparisons, null tests, and logical combinations. Escape PostgREST reserved literal characters first, then apply URLSearchParams encoding; encode resource names as path segments. Reject arbitrary URL fragments and identifier expressions. Keep partial predicates on core validation paths. Reject string predicates initially to avoid wildcard/collation parity promises.
3. Track the logical operator sequence. Normalize consecutive windows algebraically. Field projections maintain a name-to-source-field map for subsequent ordering/projection. Reject shapes needing derived tables, including filter or reorder after a window and expressions on projected computations. Never flatten such shapes into a different query.
4. Fetch pages using limit/offset and validate Content-Range, advancing by the actual returned interval. Append configured unique ordering keys to the user's order, selecting hidden key fields where needed and stripping them afterward. A capped short page is not proof of completion. Continue until the requested window ends or an empty/out-of-range response or trustworthy total proves exhaustion. Bound maximum pages and reject non-progress. If another page is required without unique keys, fail explicitly. Count uses Prefer count=exact and parses the total, applying normalized skip/take to that total. Missing exact totals are errors. No snapshot isolation is promised across requests; document concurrent-change behavior. Safely handle empty-resource/out-of-range 416 responses only when range metadata proves exhaustion.
5. Implement probes as bounded page consumers: first/any need one row, single two, elementAt an offset plus one. Reuse shared error types, but do not use helpers that swallow transport failures as defaults. HTTP/parse/authentication failures propagate. take(0) and empty execute locally without requests.
6. Expose toRequestPlan() as a credential-free description of resource, encoded parameters, terminal, and pagination policy. Plans include literal query values and are documented as potentially sensitive. Execution reads fresh headers, forwards cancellation, and stops issuing pages on iterator return. Do not retry failed reads automatically in the initial version.
7. Reject same-context join and groupJoin; route genuinely cross-context joins through core's existing opt-in seam and advertise no remote transfer hooks. All other unsupported Queryable methods use contextual throw paths. Shared convenience materializers may consume rows locally, but predicates/projections never silently fall back.

## Risks / Trade-offs

- [Offset paging under concurrent writes] → Unique deterministic order prevents unstable ties; document that separate HTTP reads are not a snapshot.
- [CORS hides Content-Range] → Fail with a setup diagnostic; tutorial includes exposed headers.
- [URL size and service restrictions] → Report service status/code and configured request-size violations; do not split filters into semantically different requests.
- [Projection/name grammar differences] → Validate identifiers and test quotes, reserved characters, aliases, and repeated filters against a live fixture.

## Migration Plan

Add the package without changing existing providers or core defaults. Pin the supported PostgREST fixture version and document it; use unit transport tests in the normal suite and a reproducible PostgreSQL/PostgREST integration fixture in CI. Update docs navigation and package README with runnable setup and a capability matrix. Rollback removes the independent package and documentation.

## References

- https://docs.postgrest.org/en/v13/references/api/pagination_count.html
- https://docs.postgrest.org/en/v13/references/api/resource_embedding.html
