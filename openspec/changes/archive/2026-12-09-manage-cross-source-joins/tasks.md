# Tasks

## 1. Native Knex execution boundary

- [x] 1.1 Guard direct joins using execution context identity. Verify with separate Knex instances exposing identical table names, base versus transaction handles, and same-context composed joins. Assert zero SQL on rejected joins and one statement on valid native joins.

## 2. Explicit cross-source execution

- [x] 2.1 Export the async core join helper and document both input orientations and the migration from direct mixed-source joins. Verify examples with arrays, array plus remote, and two independent remote sources.
- [x] 2.2 Reuse core equality and implement the additional match predicate and null extension. Verify scalar and composite keys, duplicates, empty sources, ordering, and a left join where every candidate for one outer row fails the extra condition.
- [x] 2.3 Add transfer controls and bounded independent reads. Verify opt-in, finite row, payload, batch, intermediate and output limits, absence of an exact count preflight, and rejection without a partial result. Document limits and independent snapshot behavior.

## 3. Knex pushdown and strategy selection

- [x] 3.1 Add provider capability hooks and bound scalar membership fetches. Exercise SQLite and PostgreSQL where supported. Verify binding limits, correct behavior across batches, compatible equality, preservation of a paged input, and fallback for unsupported shapes.
- [x] 3.2 Add typed, bound inline relations and translatable match conditions for supported dialects. Verify composite equality, equality plus a range, duplicate multiplicity, ordering, left null extension, and fallback when semantics cannot be preserved.
- [x] 3.3 Add strategy selection using transfer permission, known lengths or bounds, caller or cached estimates, and provider limits. Verify both remote transfer directions, absent estimates, explicit strategy errors, and execution metrics. Document why estimate queries are optional for providers and how callers can inspect the chosen strategy.

## 4. Integration and performance

- [x] 4.1 Benchmark bounded local execution, scalar pushdown and inline relation joins for small-to-large and remote-to-remote workloads. Include low and high match fan-out and record transferred bytes, round trips, latency, and database plan observations. Use the results to tune defaults and verify that strategies produce equivalent results.
