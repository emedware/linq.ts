# Design

## Context

Knex currently checks the inner's class and emits its table or subquery through the outer builder. The memory provider indexes the inner by core key equality and walks the outer in input order. The new execution path needs independent reads, optional transfer, and a shared reference implementation for matching.

## Goals / Non-Goals

**Goals:** Keep existing native query composition usable, give cross-source callers a predictable async boundary, and reduce transfer while preserving results.

**Non-Goals:** Distributed transactions, automatic staging DDL, generalized query federation, and new LQ grammar.

## Decisions

1. **Explicit async API.** Expose a core helper such as `joinAcross(outer, inner, outerKey, innerKey, project, options)` returning a promise of rows. Inputs are iterables or independently executable queryables. Options cover join kind, optional match condition, transfer authorization, strategy selection, and limits. Provider hooks expose eligible lookup and inline-row capabilities without making core depend on Knex. An explicitly requested unavailable strategy fails with a reason. Automatic mode can select any eligible strategy. Existing LQ lowering continues to use native join methods.
2. **Check native provenance before SQL compilation.** Use the actual execution client or transaction handle and any required execution scope. The current owner token can be shared by base and transaction queries. Do not infer sameness from table names, dialects, or connection configuration. Same-context table-name and composed joins retain their native path.
3. **Choose transfer direction from the inputs.** Prefer an already available small input or an input with a trusted small bound. With two remote inputs, hints or cached estimates can guide which side to read first. Query that side through its own provider and use its actual payload size to decide whether to transfer. Apply filters and projections in their original pipelines. For unknown sizes, use bounded independent reads rather than an exact count or speculative re-execution. Optional provider estimates can use plain EXPLAIN with a planning budget. Estimate result bytes and expected fan-out as well as payload size and round trips. Capture metrics and benchmark before tuning automatic thresholds.
4. **Gate and minimize transfers.** Require caller opt-in before transmitting local or remote source-derived values to a destination. Prefer bound scalar membership for selective candidate fetches. Batch only within dialect limits and when the provider can safely reconstruct candidate multiplicity and destination-relative order. Use inline bound rows for composite keys or translatable correlated conditions where supported. Include ordinals or equivalent row identity when needed to preserve duplicates and order. A candidate filter must be a superset under core equality. Final SQL matching requires compatible types, nulls, collation, conditions and ordering. Otherwise use local matching. Treat existing paging as an input boundary and use a derived query when needed and supported.
5. **Bound work and preserve join semantics.** Enforce finite limits on rows read per input, transfer bytes, batch count, intermediate rows and result rows. Enforce supported read limits during iteration or with a semantics-preserving bounded query. If a source exposes only unbounded materialization, require an enforceable input bound or fail before reading. Reuse core key handling and iterate matched pairs in input-relative order, tracking successful matches before left null-extension. Either transfer direction must keep the original logical outer and inner. An empty outer short-circuits. An empty inner short-circuits an inner join, while a left join emits the outer with nulls. Return results only on successful completion.

## Risks / Trade-offs

- Changing remote data between reads can produce results from different snapshots. Each provider retains its own transaction and isolation rules. Prefer one statement for eligible pushdown and avoid repeated source reads.
- Broad keys or missing indexes can make pushdown expensive. Track candidate fan-out and enforce read and result limits. A low row estimate does not override limits.
- Inline row syntax and limits vary by dialect. Start with SQLite and PostgreSQL coverage. Keep the provider capability contract open for future bulk staging without requiring it in the first release.

## Migration Plan

Document the direct Knex join diagnostic and the explicit API. Callers with existing federated tables can reference the table through the context that can already query it. Callers joining independent contexts can migrate to the helper or explicitly materialize. Introduce pushdown incrementally with bounded local execution available as the reference path.
