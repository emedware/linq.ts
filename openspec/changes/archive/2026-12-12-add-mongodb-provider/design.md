# Design

## Context

Core DbValue contains scalar/object expression trees but does not model BSON or missing-field semantics. Existing providers implement Queryable directly and own execution. MongoDB needs its own compiler rather than SQL emulation. See proposal.md and specs/provider-mongodb/spec.md.

## Goals / Non-Goals

**Goals:** Read-only aggregation pipelines, explicit scalar schema rules, BSON-preserving results, native equality lookup, and owned cursor cleanup.

**Non-Goals:** Writes, sessions/transactions, schema inference by scanning, arbitrary BSON expressions, array flattening, set semantics, cross-database lookup, or implicit local fallback.

## Decisions

1. Add private @linq.ts/mongodb exporting MongoProvider with a caller-owned driver Db and per-collection scalar field schemas. Use the official mongodb driver as a provider-scoped peer dependency with a pinned dev version. Schemas describe number/string/boolean nullable dotted paths, including fields referenced by predicates, join keys, and computed projections. Raw reads need no schema. Querying an undeclared field fails before I/O rather than guessing types from TypeScript or scanning samples.
2. Retain immutable ordered pipeline nodes and compile lambdas via core parsers with binding snapshots. Use $expr expressions and $literal for user values, rather than copying user objects into operator positions. Restrict field paths to declared safe path components; reject dollar-prefixed names and computed access. Implement literal string searches using expression string operations or escaped regex with explicit semantics. Keep arithmetic, coalesce, and conditionals within the declared scalar subset. Reject unsupported nodes before aggregate is called.
3. Keep raw reads untouched, including missing fields and driver BSON objects. For evaluated fields use $ifNull normalization so missing and explicit null have the same query value. Before filtering/ordering computed expressions, insert server-side type guards for declared participating fields; use an explicit failing expression on invalid documents, and wrap the resulting driver error with collection/path context. This prevents MongoDB array membership or mixed-type comparison from silently changing semantics. The supported baseline fixture must verify that the chosen guard really fails on invalid types. Require normalized scalar schemas on both sides of joins. Document this query-specific null contract rather than claim JavaScript undefined/null identity.
4. Emit stages in logical order; do not move a filter ahead of a window for optimization. Flat object/scalar projections use generated internal fields with a decoder and explicitly suppress _id unless requested. Same-database lookup uses a pipeline for the composed inner relation; apply its global filters/order/window before the correlated key comparison. Use $unwind with preserved empties for left joins and explicit null shaping. Do not use the faster shorthand equality lookup when it would introduce array or missing-key semantics.
5. Lower grouped aggregates with $group and post-group HAVING expressions. Terminal aggregates operate after preceding stages. Fill empty aggregate results according to core behavior, and guard numeric conversions against unsafe Long/Decimal128 values. Raw reads preserve ObjectId/Date/Long/Decimal128 by avoiding JSON serialization; optional result codecs are explicit and cannot change query semantics. Default null ordering is null-first ascending and null-last descending; collation is simple/binary for the supported baseline. Reject incompatible collation configuration instead of promising memory string ordering.
6. Use aggregate cursors for all executions; first/single probes append appropriate limits and any/all use bounded counterexample probes. Cursor ownership remains provider-local: close in finally on completion, iterator return, errors, and cancellation. Never close Db.client. Inspection returns cloned collection/pipeline descriptions without driver execution; use BSON-preserving cloning, not JSON round-tripping, and document that literal values can be sensitive. Guard pipeline generation against $out/$merge and arbitrary raw-stage injection.
7. Native same-context joins require identical Db identity and compatible schema/codec configuration. Other contexts route through the existing optional resolver, with no transfer hooks. Unsupported Queryable members fail explicitly; materializers reuse shared row consumers without adding a hidden expression fallback.

## Risks / Trade-offs

- [Scalar validation adds pipeline work and can limit index use] → Make schema constraints visible, test explain plans for representative filters, and document costs; do not advertise every predicate as index-backed.
- [Lookup can be expensive] → Keep joins explicit and document matching-field indexes, cardinality, and the cost of composed inner windows.
- [Driver/server feature drift] → Pin a tested MongoDB/driver compatibility baseline in the package and live fixture.
- [BSON precision] → Test raw identity preservation and exact versus unsafe terminal conversion independently.

## Migration Plan

Add the independent package, normal-suite compiler/cursor tests, and a reproducible live MongoDB integration fixture. Do not require a replica set because transactions are excluded. Add setup, scalar schema, null/missing, BSON, lookup, and capability tutorials in README and apps/docs-site. Rollback removes the provider package without modifying collections.

## References

- https://www.mongodb.com/docs/manual/reference/operator/aggregation/lookup/
- https://www.mongodb.com/docs/drivers/node/current/crud/query/cursor/
- https://www.mongodb.com/docs/drivers/node/current/aggregation/pipeline-stages/
