<p align="center">
  <img src="https://linq-ts.emedware.dev/favicon.svg" width="96" height="96" alt="linq.ts logo" />
</p>

# @linq.ts/postgrest

Read-only PostgREST provider for `linq.ts`: deferred LINQ queries over a PostgreSQL-backed HTTP API, with explicit paging and translation boundaries. Browser-safe — credential ownership stays with the caller.

```ts
import { PostgrestProvider, PostgrestQueryable } from '@linq.ts/postgrest'

interface User { id: number; name: string; age: number; dept: string }

let token = '…'
const provider = new PostgrestProvider({
  baseUrl: 'https://db.example.com/rest/v1',
  // Injected transport (defaults to global fetch). The provider never owns it.
  fetch: (url, init) => fetch(url, init),
  // Per-execution headers: read fresh for every terminal, never stored on queries.
  headers: () => ({ Authorization: `Bearer ${token}` }),
  pageSize: 100,
  resources: { users: { uniqueKeys: ['id'] } },
})

const rows = await provider
  .from<User>('users')
  .where((u) => u.age > 25)
  .orderBy((u) => u.age)
  .select((u) => ({ name: u.name, age: u.age }))
  .toArray()

// Deferred inspection: no requests, no credentials in the plan.
const q = provider.from<User>('users').where((u) => u.age > 25).skip(5).take(10)
if (q instanceof PostgrestQueryable) {
  q.toRequestPlan() // Inspect the provider-specific plan after generic query operators.
}

// Streaming iteration stops requesting pages when the consumer breaks.
for await (const row of q) { /* … */ }
```

## Setup: transport and header ownership

- `new PostgrestProvider({ baseUrl, fetch?, headers?, pageSize?, maxPages?, resources?, signal? })`. Composition and `toRequestPlan()` inspection send **zero** requests; every terminal performs fresh reads.
- **Injected transport**: pass your own `fetch` (or rely on the global). The provider issues `GET` requests only and owns no client lifecycle.
- **Header ownership**: authentication lives in the `headers` supplier, called once per terminal execution — token rotation between executions is honored. Headers are never stored on query objects and never appear in request plans (plans may still contain literal filter values: treat them as potentially sensitive).
- **Unique keys**: declare `resources.<name>.uniqueKeys` (columns that together identify a row). Multi-page reads append them as deterministic tie-breakers; without them, a read needing a second page fails explicitly instead of returning unstable partial results.
- There are no writable roots: no `table()`, no writes, no transactions (`beginTransaction` rejects). `empty()` returns no rows without requests.

## Server setup: CORS and authorization

Browser calls need the range headers exposed, or paged reads fail with a setup diagnostic:

```ini
# postgrest.conf
server-cors-allowed-origins = "https://app.example.com"
# expose Content-Range so the browser can read it:
db-extra-search-path = public
```

In practice, put PostgREST behind your proxy/gateway with
`Access-Control-Expose-Headers: Content-Range, Accept-Ranges` and keep row-level security (RLS) + role grants on the PostgreSQL side: the provider only forwards the caller's `Authorization` header, it never invents privileges.

Cancellation: pass `signal` in the provider options (or rely on the injected fetch honoring it) — aborted executions never issue further pages.

## Paging guarantees (and their limits)

- Requests use `limit`/`offset` plus `Prefer: count=exact` on the first page; paging advances by the **returned `Content-Range` interval**, so a server-capped short page is never mistaken for the end. Exhaustion is proven by an empty page, reaching the exact total, or a `416` whose `*/total` matches the known total.
- Missing/unparseable `Content-Range`, non-progressing pages, and page-budget (`maxPages`) overruns fail explicitly (`PostgrestPaginationError`).
- **No snapshot isolation**: separate page requests are separate reads; concurrent writes can shift rows between pages. Deterministic ordering (your `orderBy` + unique tie-breakers) prevents tie instability, but a changing dataset can still duplicate/skip rows across the page boundary.
- No automatic retries: a failed page surfaces as `PostgrestRequestError` (HTTP status + service code preserved) or a transport error, never as a partial result.

## Capability matrix

| Operation | PostgREST behavior |
| --- | --- |
| `where` column-to-literal comparisons, null checks, `&&`/`\|\|`/`!` | Pushed down (`eq/neq/lt/gt/lte/gte/is.null`, `or=(…)`) |
| Partial-object predicates | Pushed down with shared validation (scalars + `null` only) |
| `select` flat fields / aliases, scalar `select` | Pushed down (`select=alias:field`) |
| `orderBy`/`thenBy` (+`Descending`), `reverse()` on ordered queries | Pushed down (`order=field.asc,…`) |
| `skip`/`take` (normalized windows) | Pushed down (`offset`/`limit`) |
| `count` (`Prefer: count=exact`) | Exact, window-adjusted |
| `any`/`first`/`single`/`elementAt` (+`OrDefault`) | Bounded probes (1–2 rows across capped pages) |
| `last`, `all` | `last` materializes the window; `all` probes for a counterexample |
| `toDictionary`/`toLookup`/`toHashSet`/`toList`, `aggregate` | Explicit local materialization, then fold |
| Arithmetic/string-function predicates, computed/nested projections | Reject before requests (`UnsupportedPostgrestExpressionError`) |
| Filter/reorder/select after a window; second `select` | Reject before requests (no derived-table pushdown) |
| `groupBy`/`countBy`/`aggregateBy`, set ops, `distinct`, `selectMany`, `zip`, sequence ops (`append`/`chunk`/…) | Reject explicitly — materialize with `toArray()` first |
| `sum`/`avg`/`min`/`max` aggregates | Reject (beyond exact count is out of scope) — `count()` or local fold |
| Same-endpoint `join`/`groupJoin` | Reject (no relationship embedding); cross-context joins route through core's opt-in resolver seam |
| `range`/`repeat` (provider) | Explicit local generators (no requests), like sibling providers |

Unsupported expressions reject **before** any request and name the offending shape. Nothing ever falls back to hidden local evaluation: local work happens only when you explicitly materialize (`await q.toArray()`), then query the rows with the in-memory provider.

## Errors

- `UnsupportedPostgrestExpressionError` — untranslatable lambda/shape (pre-request).
- `PostgrestRequestError` — non-2xx service response; `.status`, `.code`, and the service message are preserved. Authentication failures propagate through `OrDefault` terminals instead of becoming defaults.
- `PostgrestPaginationError` — paging cannot be proven complete (missing range metadata, no unique keys, budget, non-progress).
