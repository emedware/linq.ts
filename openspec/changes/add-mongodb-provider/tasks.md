# Tasks

## 1. Package schemas and deferred roots

- [ ] 1.1 Create private packages/mongodb with ESM/CJS/types exports, core dependency, official driver peer and pinned dev version; verify workspace build and package import/type smoke tests.
- [ ] 1.2 Implement MongoProvider with injected Db, scalar path schemas, immutable roots, binding snapshots, empty, and read-only boundaries; verify undeclared path errors, no-I/O composition, and exclusion of writes/transactions.
- [ ] 1.3 Document collection roots, caller ownership, raw reads, and scalar schema declaration in README; compile the setup example.

## 2. Pipeline expressions and semantic guards

- [ ] 2.1 Implement DbValue to aggregation expression lowering using $literal, safe declared paths, literal string searches, and partial-predicate validation; verify dollar-prefixed values, regex metacharacters, bound snapshots, nulls, and unsupported expressions.
- [ ] 2.2 Implement missing-to-null evaluation and server-side scalar type guards before participating expressions; verify missing versus explicit null, raw document preservation, array rejection, and mixed-type errors against the real pinned server.
- [ ] 2.3 Implement ordered projection/sort/window stages with scalar unwrapping and explicit _id handling; verify filter-after-window, aliases, internal-name collisions, and documented null/collation order.
- [ ] 2.4 Add BSON-preserving deferred pipeline inspection and contextual unsupported-method errors, including guard against mutating/raw stages; verify no commands execute during inspection/rejection.
- [ ] 2.5 Document null/missing rules, scalar validation costs, projection behavior, inspection sensitivity, and expression support in README and apps/docs-site; check examples against compiler fixtures.

## 3. Joins aggregates and cursor execution

- [ ] 3.1 Implement same-context equality $lookup with globally scoped composed inner filters/windows and left-join null shaping; verify inner paging occurs before correlation and cross-context joins retain the core opt-in boundary.
- [ ] 3.2 Implement scalar grouping, aggregate HAVING, numeric terminals, and bounded quantifier/element probes; verify empty behavior, windowed counts, one aggregate command, and cardinality errors.
- [ ] 3.3 Implement raw BSON-preserving decoding and safe numeric terminal conversion with explicit optional result codecs; verify ObjectId/Date/Long/Decimal128 identity and unsafe precision failures.
- [ ] 3.4 Implement aggregate-cursor iteration, materializers, abort support, and finally cleanup; verify early return, execution/decode errors, first/single probes, and caller-client reuse.
- [ ] 3.5 Add a reproducible live MongoDB fixture and CI job pinned to the supported server/driver range; run lookup/group/schema/type parity tests and explain representative filters to document index costs.
- [ ] 3.6 Update README and apps/docs-site with cursor lifecycle, BSON examples, same-database join boundaries, index guidance, and the complete capability matrix; run documented examples against the fixture.

## 4. Final integration verification

- [ ] 4.1 Run the project test suite, typecheck, workspace build, and import/publish checks; confirm the MongoDB driver stays out of browser/core default bundles and existing providers remain unchanged.
- [ ] 4.2 Run npx biome check . and build updated apps/docs-site navigation/tutorials; report unrelated baseline failures separately.
- [ ] 4.3 Run openspec validate add-mongodb-provider --strict and review every requirement against implementation/test evidence before marking tasks complete.
