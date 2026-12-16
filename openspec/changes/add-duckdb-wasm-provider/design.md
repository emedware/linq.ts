# Design

## Context

Core already provides expression IR and asynchronous query contracts. The Knex package owns useful lowering algorithms, but its approximately 1,100-line engine and 3,200-line provider are coupled to Knex builders. Extracting a universal SQL layer first would entangle a new provider with regression risk. See proposal.md and specs/provider-duckdb-wasm/spec.md.

## Goals / Non-Goals

**Goals:** SQL analytics over caller-prepared relations, correct query scope, parameter safety, explicit Arrow codecs, and browser batch iteration.

**Non-Goals:** Replacing Knex, retrofitting every SQL dialect, file ingestion APIs, worker ownership, persistence management, writes, transactions, or arbitrary nested result shaping.

## Decisions

1. Add a private @linq.ts/duckdb-wasm package with DuckDbWasmProvider accepting an existing AsyncDuckDBConnection. Export an explicit relation identifier representation for schema/name components; a plain string denotes one identifier, not raw FROM SQL. Let callers use DuckDB registration/ingestion APIs to prepare tables and views. Keep DuckDB WASM and Arrow as provider-scoped peer dependencies with pinned development versions. Importing the provider must not instantiate workers or load WASM.
2. Build an immutable provider-local relational model with source, filter, projection, order, window, distinct, set, join, and group nodes. Compile nodes recursively with generated quoted aliases, separate value bindings, and subqueries at semantic boundaries. Build the dialect-specific expression renderer from core DbValue. Reuse the reviewed algorithms and tests from Knex conceptually, without importing Knex or changing its compiler contract. Defer shared SQL package extraction until two implementations demonstrate stable reuse.
3. Support the expression subset in the spec with DuckDB-specific string functions, booleans, and safe parameter handling. Match literal string searches rather than LIKE wildcard behavior. Normalize null semantics to the established SQL-provider contract and test null-heavy fixtures against explicit expected SQL behavior; use memory parity only where the contracts agree. Column type metadata comes from prepared result metadata or caller relation declarations, not TypeScript generics at runtime. Unsupported operators fail before statement preparation.
4. Wrap paged sources before filters/aggregates as required. Equality joins scope outer and inner independently, preserving composed inner windows. Group scalar keys and aggregates directly; HAVING uses aggregate expressions. Set operands with windows/order become derived relations. Define numeric empty-terminal behavior using core throwEmpty and sum-zero semantics. Implement shared materializers over the result reader and bounded probes for first/single/elementAt. Reject all remaining methods with a published matrix.
5. Use prepared statements for every query with values. toSQL()/toQueryPlan() render without preparation. toArray consumes batches into rows; the async iterator uses prepared send and decodes each batch lazily. Close statement/readers in finally paths, including early break and decode errors. Serialize executions per injected connection using a shared WeakMap lease so multiple provider instances cannot overlap it; release the lease on cleanup. Caller operations outside this lease must not overlap provider reads, as documented. Cancellation forwards to the driver when available and always closes the active reader; iterator disposal never closes the supplied connection.
6. Arrow decoding creates plain objects. Preserve null/boolean/string/finite number; preserve 64-bit integer columns as bigint; represent decimal columns as exact strings by default; preserve temporal columns as their documented raw precision-aware representation with optional caller codecs. Nested unsupported Arrow types fail contextually unless a caller decoder is configured. Numeric terminals convert integer/decimal values only if safely representable under the numeric contract; fail on overflow, non-finite results, or unrepresentable exact decimals. Projected booleans use native DuckDB booleans rather than Knex marker strings.
7. Same-context means the same injected connection and compatible relation/type configuration. Different contexts enter the existing optional join resolver and advertise no bound-transfer pushdown. Do not import its runner into the default package.

## Risks / Trade-offs

- [A second SQL renderer duplicates logic] → Keep it provider-local initially and cover operator scope with parity and query-shape fixtures; extract only proven common code later.
- [WASM startup and browser memory] → Caller owns setup; iterate Arrow batches and demonstrate large local datasets without claiming unlimited capacity.
- [Arrow precision or dependency drift] → Pin a supported compatibility range and test bigint, decimal, timestamp, null, and decoder failures.
- [Connection cancellation/concurrency] → Test leases, early return, queued execution cancellation, and subsequent connection reuse against the actual pinned runtime.

## Migration Plan

Add the provider independently, retaining all existing Knex dependencies and behavior. Run compiler tests in the ordinary suite and real DuckDB WASM tests using a reproducible runtime fixture; add a browser smoke fixture for worker assets, prepared execution, and early iterator cleanup. Publish setup guidance in README and apps/docs-site. Rollback removes the new package without migrating stored data.

## References

- https://duckdb.org/docs/stable/clients/wasm/overview
- https://www.duckdb.org/docs/1.4/clients/wasm/query
- https://shell.duckdb.org/docs/classes/index.PreparedStatement.html

## Import boundaries

Conform to [provider-entrypoints](../add-provider-entrypoint-separation/specs/provider-entrypoints/spec.md). DuckDB-wasm default entry owns direct queries. Keep future synchronization exports separate if introduced. This reference adds no push/pull implementation to the current read-provider scope.

Verify packed ESM/CJS loading, declaration isolation, and browser module graphs. Browser client entries exclude remote LINQ implementations, query compilers, drivers, and server setup/assets. Driver-backed server entries may use their driver without depending on direct provider classes. Shared low-level transport code remains reusable. The shared separation change owns common boundary tooling and canonical Knex migration. This change owns its concrete entry implementation and checks.
