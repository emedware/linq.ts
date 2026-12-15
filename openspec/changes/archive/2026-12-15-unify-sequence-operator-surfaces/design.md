# Design

## Context

See proposal.md for motivation. `QueryableShape` already shares `reverse` and `selectMany`; eight remaining operators are declared only on `SyncQueryable`. `MemQueryable` wraps `DirectQueryable` but only supplies `reverse`, `zip`, and `selectMany` from this group. `MemTable` mixes the remaining extras directly from its sync delegate with a cast rather than adapting results. This makes root and derived queries differ at runtime and in types.

The `mem-sequence` installer owns nine of the ten operators; `selectMany` is base API. The registry and sync entry are deliberately parser-free and avoid loading the async stack. Remote implementations and client-row wrappers in Knex and MongoDB implement `Queryable`, as do IndexedDB and Sheets. Tables, write-only guards, cross-join guards and scoped combinators use shared method-name lists.

The existing `query-set-operations` requirement mandates absent SQL methods, with an exception for ordered reversal. Its delta explicitly changes that contract. Existing filtering and flattening requirements remain applicable without changes to their semantics.

## Goals / Non-Goals

**Goals:** Centralize operator signatures, preserve actual execution flavor through roots and chains, and keep memory algorithms and feature loading unchanged. Ensure every interface implementation provides a real method or a deliberate diagnostic.

**Non-Goals:** A general AsyncIterable engine, awaited callbacks, broader zip/selectMany inputs, automatic remote fallback, or a new type-level capability framework. Async memory continues to adapt a synchronous backing source; this change makes no new streaming or buffering guarantee.

## Decisions

### Shared signatures with flavor-dependent results

Move the eight missing signatures into `QueryableShape`. Same-element methods return `Self`; `chunk`, `zip`, and existing `selectMany` use `SameFlavor<Async, Output>` as appropriate. Keep the existing synchronous iterable/sync-query input contract for zip and flattening. Preserve any currently accepted concrete memory-query unwrapping without promising arbitrary async inputs. Remove redundant declarations and memory-root-only extras types once shared table forwarding covers them.

Alternative: retain extras only on concrete memory types. That leaves generic memory queries and ordinary chains inconsistent. A capability-parameterized query hierarchy would be a larger breaking redesign than this change needs.

### Adapt the existing memory pipeline

Implement missing methods on `MemQueryable` by applying the operator to `directSource` and wrapping its result, matching `reverse`. Keep existing zip/selectMany guards. Extend normal `AQueryTable` declarations and forwarding so async `MemTable` reads go through `queryable()`; remove its special sync-extras mixin. Preserve explicit `syncQueryable` access and sync table behavior.

Alternative: add a separate async implementation of each kernel. This duplicates algorithms without adding capability for current memory roots. Casting direct sync results is the existing bug and is removed.

### Explicit provider capability errors

Add callable rejection methods for unsupported newly shared operators on native Knex, MongoDB, IndexedDB and Sheets queries. Identify operator/provider and advise explicit materialization followed by local querying. Reject at invocation before any row fetch; preserve current translations and guards for reverse/selectMany. Existing explicitly client-evaluated row adapters forward to the completed async memory adapter and retain async results; they need no new hidden fallback boundary.

Alternative: absent methods provide stronger compile-time exclusion but contradict the shared interface chosen here. Automatic materialization would introduce surprising I/O and memory use and is excluded.

### Preserve plugin boundaries and guard coverage

Rename sync-only method lists to sequence-oriented names, retaining small composable blocks and avoiding runtime filtering. Update table forwarding, write-only guards, scoped combinators, cross-join guards and manifest tests together, without duplicate installation. Keep `selectMany` base and the other nine operations gated by `mem-sequence`. New forwarding must not statically import feature kernels or pull async modules into sync bundles.

### Validate runtime shape as well as result values

Exercise every operator on sync/async memory roots and derived chains, including Set and generator sources, projection output inference, actual promise terminals and async iteration. Cover partial predicates, disabled plugins, duplicate-preserving append/prepend, empty inputs and unequal zip lengths using existing kernel semantics. Verify remote rejections do not execute queries and existing ordered SQL reversal remains native. Keep write-only queries unreadable through every added method.

## Risks / Trade-offs

- Third-party `Queryable` implementers gain required methods → document the provider migration and allow explicit unsupported stubs.
- Callers may rely on incorrectly synchronous memory-root results → mark the runtime correction as breaking and show awaited usage.
- Generic signatures can lose output inference → typecheck generic helpers and root/derived chunk, zip and selectMany chains in consumer fixtures.
- Shared forwarding may weaken write-only or scope guards → enumerate the new methods in guard regressions.
- Imports may enlarge sync bundles → run existing static import and packed sync fixture checks while preserving plugin ownership.

## Migration Plan

Land shared types, adapters, provider methods and guards in one coordinated change so every implementation compiles. Update the old absent-method parity assertions and publish migration documentation with the API change. Existing sync consumers keep plain-value terminals; async callers await terminals consistently. Run the normal release/consumer checks before release. Rollback reverts the coordinated change and documentation together; no persisted data migration is required.
