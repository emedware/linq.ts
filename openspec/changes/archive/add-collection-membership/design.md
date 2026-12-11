# Design

## Context

See proposal.md for motivation. `bindings.ts` currently validates scalar-only values; parser scopes turn each binding into a DbAtom. `nodes.ts` accepts member calls generically, but free identifiers reject and DbAtom excludes collections. Knex has string predicates but no membership operation. IDB evaluates IR through its own operator table; Sheets validates parsed expressions then executes frozen lambdas locally. Existing explicit-bind tests intentionally reject arrays and must change with the delta contract.

## Goals / Non-Goals

**Goals:** Translate immediate scalar arrays such as `[1, 2, 3].includes(u.id)` without explicit bindings; validate receiver kind once during binding/composition; share one membership IR operation; preserve scalar bindings and parser-free memory/sync imports; maintain nullable boolean parity for equivalent typed provider data.

**Non-Goals:** General runtime TypeScript reflection, implicit closure capture, SQL array-column operations, Map/custom has methods, collection-valued projections, and parameter-limit batching.

## Decisions

### Binding snapshots retain receiver kind

Extend BindValue with readonly scalar arrays and ReadonlySet inputs; internally keep a discriminated collection snapshot with receiver kind, element kind, and copied primitive contents. Retain existing scalar validation unchanged. Collections accept one non-null primitive type plus null; reject sparse arrays, undefined elements, non-finite numbers, nested values, and mixed primitive types. This conservative initial policy avoids SQL coercion between list elements. Empty/all-null collections have no non-null kind. These restrictions are proposed additions, not existing behavior.

For frozen native lambdas, provide detached arrays or Sets reconstructed from the snapshot. Do not rely on Object.freeze(Set) to prevent mutation: snapshot storage must not expose a mutable Set shared with callers or separate lambda invocations. Native membership remains available without importing acorn into default/sync entries. Generic iterable support was rejected because it expands runtime behavior and can execute arbitrary iteration.

### Inline literals and dedicated collection IR with one boolean membership operation

Add a collection DbValue node and corresponding predicate node; do not broaden scalar DbAtom to arbitrary objects. Scope construction preserves collection metadata. Normalize inline-array includes, bound-array includes and bound-Set has, with exactly one argument, to a membership operation returning boolean. Reject collection nodes outside a membership receiver at composition. Keep lambda shadowing and unbound identifier diagnostics. A method name alone cannot identify collection semantics; preserve string contains handling. Inline array literals lower to the same collection IR without a binding scope. Validate dense scalar elements with the shared collection validator; reject spreads, nested collections, and row-dependent elements. No per-row receiver type inference is required.

Core operations and IDB evaluation implement the normalized membership operation. Sheets continues its existing parse-validation plus frozen-native-lambda path. Native memory callbacks retain their ordinary JavaScript behavior; remote unsupported forms reject during composition. Update the lq expression-call vocabulary for includes/has, regenerate established editor artifacts if needed, and exercise an emitted bind/where chain without inventing a new lq keyword.

### Total boolean SQL before applying negation

Split null from non-null list values. For scalar SQL expression x and non-null values V, use `(x IS NOT NULL AND x IN (?, ...))`; if null is present, OR that with `x IS NULL`. Use `x IS NULL` for null-only lists and a constant false for empty lists. Preserve expression bindings each time x occurs. These expressions are never SQL unknown, so existing NOT and boolean projection marker handling work correctly. Reuse scoped column lowering for joins and nested scalar expressions.

Use individual parameters, never interpolate values, and do not materialize database rows. Direct raw IN/NOT IN was rejected because nullable rows break JavaScript negation semantics. Type compatibility and database collation remain subject to the existing typed-column contract; this feature does not promise to normalize database storage or collations to JavaScript for arbitrary heterogeneous data.

## Risks / Trade-offs

- [Large lists exceed driver parameter limits] → Keep one-statement behavior and propagate driver errors; document limits rather than silently batching or filtering locally.
- [Snapshot mutation leaks across providers] → Test mutation before composition, after composition, between executions, and after descendant rebinding for arrays and Sets.
- [SQL type coercion/collation differs from JS] → Restrict list element kinds, test equivalent typed data, and document the existing database representation boundary.
- [New IR node missed by a consumer] → Cover provider evaluation, boolean type inference, exports, scoped parsing, and scalar-context rejection explicitly.

## Migration Plan

Land binding/IR foundations, parser/evaluator support, then Knex lowering and parity coverage in this change. Publish documentation with the additive API. No persisted data migration is needed. Rollback reverts the feature and restores collection rejection; callers adopting collection bindings would need to remove them.
