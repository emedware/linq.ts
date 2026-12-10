# Design

## Context

See proposal.md for motivation. `DirectQueryable` in `packages/core/src/mem-linq.ts` currently owns every read operator and uses a shared handler dictionary; a live instance retains the entire implementation. `MemQueryable` wraps that core for async behavior. `mem-sync.ts` supplies sync table shells. `mem-cud.ts` combines every mutation runner, source-driven planner, sync table class, and a top-level installer that replaces the sync store's factory/executor. `mem.ts` is currently the async store implementation, not a public plugin subpath, and imports the combined write implementation. `index.ts` exports that store plus factories. `emit-sync.ts` imports write-only lifecycle support from `core/mem-cud`; the plugin currently chooses read versus full-write emit entrypoints for a whole transformed module.

The preceding bundle work produced an ordered-read baseline of 16624 minified / 5036 gzip bytes. Its CUD fixture still exceeds existing ceilings; implementation must capture and explain that baseline rather than silently raise ceilings. Current specs conflict with the new shape: sync-read-entry promises all reads without imports and names mem-cud, sync-cud still mentions removed fromScalar, and cud-collapse prohibits dynamic member injection. The deltas explicitly replace those packaging/prerequisite requirements while retaining execution semantics.

## Goals / Non-Goals

**Goals:**
- Enable fine-grained memory capabilities for both execution flavors while retaining normal fluent types, concrete root identities, and shared execution logic.
- Make narrow feature bundles smaller than full-memory equivalents; make isolation enforceable on packed artifacts and report historical size differences.
- Make the full-memory choice exactly `import '@linq.ts/core/mem'`, with no API exports from that module.

**Non-Goals:**
- Per-operator public subpaths or compiler rewriting into functional operators.
- Changes to LQ grammar, supported lowering shapes, remote-provider execution, cross-source join policies, or transaction semantics.
- A compatibility alias for mem-cud, new synchronous transaction APIs, or implementing the separate versioned-CUD change.

## Decisions

### 1. Explicit feature ownership

Use the following ownership manifest for both runtime dispatch and compiler dependency collection. Module names below are subpaths of `@linq.ts/core/`.

- Base API: factories `from`/`range`/`repeat`/`empty`, iteration, `where`, `select`, `selectMany`, `skip`, `take`, `bind`, element-access terminals, `any`/`all`/`contains`/`sequenceEqual`, `count`/`longCount`, `toArray`/`toList`/`toDictionary`/`toHashSet`, and `cast`/`ofType`. Table verb signatures and small dispatch/error stubs remain available.
- `mem-order`: `orderBy`, `orderByDescending`, `thenBy`, `thenByDescending`, `order`, `orderDescending`.
- `mem-set`: `distinct`, `distinctBy`, `union`, `unionBy`, `intersect`, `intersectBy`, `except`, `exceptBy`.
- `mem-group`: `groupBy`, `countBy`, `aggregateBy`, `toLookup`.
- `mem-join`: local `join` and `groupJoin`.
- `mem-aggregate`: `sum`, `avg`/`average`, `min`, `max`, `minBy`, `maxBy`, terminal `aggregate`.
- `mem-sequence`: `concat`, `append`, `prepend`, `reverse`, `skipWhile`, `takeWhile`, `skipLast`, `takeLast`, `chunk`, `zip`, `defaultIfEmpty`.
- `mem-insert`: `insert`, `insertGet`.
- `mem-update`: `update`, `updateGet`.
- `mem-delete`: `delete`, `deleteGet`.
- `mem-merge`: `upsert`, `upsertGet`, `mergeFrom`, `mergeFromGet`, `deleteFrom`, `deleteFromGet`. Source materialization and staged multi-row matching justify grouping these operations together; the diagnostic for deleteFrom explicitly names mem-merge, not mem-delete.
- `mem-transaction`: the existing async memory store's transaction/beginTransaction capability. It does not enable any write verb; operations within a transaction still require their own write plugins.
- `mem`: imports every installer above, with no public value exports. Cross-provider `join-across` remains independent; a memory-to-remote join needs the relevant local entry operation plus that existing runner.

`aggregateBy` stays with grouping because it yields keyed groups, while terminal reductions belong to aggregation. `concat` stays with sequence operations because it requires no set equality. No public `mem-extra` or `mem-cud` alias is added. Every existing method must be accounted for by a manifest completeness check.

Alternative: individual plugin per method. Rejected for public API complexity. Alternative: one read plugin plus one write plugin. Rejected because it retains most of the present bundle cost.

### 2. Concrete methods dispatch to optional implementations

Keep cheap declared methods/stubs on concrete query and table classes. Put the feature implementations in leaf modules registered into a shared, parser-free internal dispatch module. Base modules import only the registry, base helpers, and type declarations, never optional installer modules. Dynamic prototype member injection and Proxy roots are unnecessary; the documented exception to cud-collapse is implementation registration behind existing members.

The registry has feature-specific slots, with a central operation-to-feature manifest used for diagnostics. Installed slots hold flavor-neutral iterable transforms, reducers, or mutation handlers. It must not import either memory adapter. Move optional entries out of the base arrayOpHandlers object too; otherwise runtime dispatch will keep their generator bodies alive despite moving public methods. Extract shared stable-key, indexing, cloning, snapshot, cardinality, and source-validation helpers as neutral leaves. An internal helper dependency must not invoke a public optional operation or install its family.

Query/store wrappers adapt these same implementations to sync values or promises. Async store construction must stop importing the write implementation as a side effect. Split transaction mechanics from the async store shell so disabled transaction support has the same explicit diagnostic boundary. Preserve the existing `mem` store value at `core` and query APIs at `core`/`core/sync`; the public `core/mem` module has a separate source entry name, avoiding confusion with today's internal mem.ts implementation.

Registration is additive and idempotent. Shared dispatch is consulted at operation use, so roots created before installation also work afterward. Duplicate registrations cannot wrap execution twice. Do not retain the current competing installers that replace `from()` independently for each feature. Keep stable Array/Set shells and dispatch writes by command kind, sharing scalar/object eligibility rules. Missing-feature checks occur before enumeration for optional reads and before mutation for writes. Deferred commands stay non-executing during construction, with checks repeated at execution as needed.

Alternative: pure annotations on prototype installation. Rejected because removing a needed mutation can silently break enabled tables. Alternative: dynamic imports of operator modules. Rejected by the static-import contract and synchronous operation semantics.

### 3. Shared write execution, independent public capabilities

Separate command lifecycle from operation implementations: sync/async write-only queryables and LQ emit helpers depend on neutral dispatch and validation, not mem-cud. Each write plugin registers only its own command kinds. Count and returning modes share the same operation runner. Merge/upsert may reuse private insertion/patch helpers without enabling public insert/update methods; importing a dependency must not make unrelated capability probes succeed.

Preserve clone discipline, expected-one checks, full-table guards, array/Set ordering, scalar restrictions, staged matching before mutation, and returning snapshots. Transaction execution dispatches through the same enabled handlers on staged collections; transaction installation must not capture a complete mutation-handler dictionary. Missing plugin errors inside a transaction follow normal rollback and settlement behavior.

### 4. Compiler requirements come from lowering

For `flavor: 'sync'` only, record feature requirements alongside emitted operations during lowering, using the same operation-to-family ownership data through a small manifest export suitable for build-time use. Include helper-introduced operations such as groupJoin/defaultIfEmpty, source-query features, and write kind. Union requirements across templates, deduplicate against existing bare imports, and inject static `import '@linq.ts/core/mem-X'` statements. Keep full `mem` opt-in solely an application choice. Async compilation, including the default flavor, injects no memory plugins and preserves application-written imports.

Do not infer dependencies by searching arbitrary generated strings or by only matching template keywords. `compileBody` can retain its current string return contract while an internal lowering result carries metadata for compileSource/plugin transforms. Keep read versus write helper isolation, but remove any monolithic installer import from helper dependency graphs. Async and sync lowering keep current placeholder snapshot semantics, deferred writes, and source maps. Handwritten fluent code and runtime tags receive no automatic module loading; users import their desired capabilities.

Async compiled code may target memory, Knex, or another provider through dynamically supplied queryables. The compiler does not double-check or infer that a target is memory-backed. Therefore async lowering and its emit-helper graph must not install memory plugins. Async memory applications import narrow plugins or `core/mem` themselves; provider-native operations need none. A runtime provider probe cannot justify a static memory import, because that import would already retain the memory implementation. Add default/explicit async Knex and memory regression cases, including missing opt-in and preserved explicit imports. Sync compilation targets the sync memory runtime and retains automatic imports. This change does not alter SQL lowering or cross-provider transfer policy.

### 5. Packaging is part of correctness

Add explicit ESM/CJS/types export mappings for plugin subpaths and tsdown entrypoints. Replace blanket `sideEffects: false` with an accurate allowlist of emitted installer entry files and any emitted registration chunks that require retention. Inspect the built graph rather than assuming a source-path allowlist applies to generated chunks. Pure runtime/helper files remain tree-shakeable. Test both direct feature imports and umbrella imports with packed packages; workspace aliases alone cannot prove published side-effect retention.

Plugin installers reference only neutral registries and implementations. They must not statically import async memory store/table/queryable classes: even the full umbrella in a sync application must let those adapters disappear. The full umbrella intentionally includes all operator and write implementations; its size is a convenience trade-off, not the narrow-path target.

### 6. Bundle controls and migration

Extend fixtures/lq-sync with base-only, ordering-only, insert-only, no-opt-in read/write, representative combined features, and full-memory controls. Keep plain/minified and gzip reporting. Use isolated module processes for plugin absence tests so imports in one test cannot enable another. Verify real results and missing-feature errors along with markers/module attribution; minified identifiers alone are insufficient evidence of absence. Capture all pre-change byte baselines at implementation start, then report historical minified/gzip differences honestly. For this pre-publish milestone, completion requires feature isolation and smaller narrow bundles than full-memory equivalents, rather than beating every historical size target. Preserve the current per-entry regression guards; further historical-baseline reductions are follow-up optimization.

Update root API tests, runtime-tag tests, provider integration, fixtures, example code, relevant build skill guidance, and apps/docs-site to import explicit families or the full mem plugin. Retain the user-facing memory store name `mem`; distinguish it clearly from the side-effect module path. Retire current public mem-cud references outside archived history. Coordinate the in-flight group-continuation and versioned-CUD changes at the manifest and command-kind boundaries rather than editing their planning artifacts.

## Risks / Trade-offs

- [Small fluent wrappers and diagnostic names remain in the base bundle] → Measure their cost; defer functional per-operator compilation unless family splitting proves insufficient.
- [Async wrappers or transactions accidentally retain all features] → Enforce narrow async and sync packed-bundle controls and inspect retained module attribution.
- [Bundlers drop bare imports or shared chunks duplicate registry state] → Accurate generated-file side-effect metadata, shared chunk identity, and ESM/CJS packed execution tests.
- [Global installation contaminates negative tests] → Separate processes per capability selection; test roots created before installation without runtime import expressions in shipped code.
- [Narrow write handlers differ from legacy semantics] → Reuse shared helpers and run existing parity, returning, scalar, atomicity, and transaction suites under narrow and umbrella imports.
- [Base footprint is still larger than desired] → Keep acceptance tied to measured reductions; consider moving further base materializers/binding support only in a subsequent explicitly scoped proposal.

## Migration Plan

1. Capture current bundle baselines and implement registry/leaf extraction behind existing behavior tests.
2. Switch read and write adapters to explicit feature dispatch; add narrow installers and full side-effect umbrella.
3. Switch compiler emit dependencies and generated imports, then update all non-archived examples/tests/docs and package exports. Remove public mem-cud with no alias before first publish.
4. Repack and execute the full fixture matrix, run repository checks, and ratchet ceilings from verified output. If isolation or semantics fail, keep the change unshipped; no external-user compatibility migration or deployment is required.

## Completion scope adjustment (2026-12-10)

The user accepted the current size-clamp misses for this milestone. Historical size targets are informational; narrow versus full-memory reduction and feature isolation remain required. The transaction opt-in leak was fixed during archive review and all functional/packaging checks pass. Further base/ordering wrapper overhead reduction is deferred.
